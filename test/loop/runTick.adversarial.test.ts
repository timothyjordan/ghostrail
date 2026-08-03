import { describe, expect, it, vi } from "vitest";
import type { GhostrailConfig } from "../../src/config/schema.js";
import {
  type Agent,
  type AgentOutcome,
  type Backend,
  type Gate,
  type GateResult,
  type Lock,
  type LoopDeps,
  type Publisher,
  type PullRequest,
  type Source,
  type WorkItem,
  type Workspace,
  runTick,
} from "../../src/loop/index.js";

// ---------------------------------------------------------------------------
// Test doubles + fixtures. Nothing here reads the implementation: every port is
// a hand-built fake whose behavior is dictated by the routing spec, and the
// oracle for each assertion comes from the spec text, never from observed code.
// ---------------------------------------------------------------------------

// SourceKind / BackendKind are opaque literal unions in the facade. Their exact
// members are irrelevant to runTick's routing contract, so we produce a value of
// the right *type* without pinning a specific literal (which we cannot know).
const SOURCE_KIND = "linear" as unknown as GhostrailConfig["source"]["kind"];
const BACKEND_KIND = "worktree" as unknown as GhostrailConfig["backend"]["kind"];

function item(id: string, title = `Item ${id}`): WorkItem {
  return { id, title };
}

function makeWorkspace(it: WorkItem): Workspace {
  return { dir: `/ws/${it.id}`, branch: `ghostrail/${it.id}` };
}

interface ConfigOverrides {
  gateCommands?: string[];
  openPr?: boolean;
  maxItemsPerRun?: number;
}

function makeConfig(overrides: ConfigOverrides = {}): GhostrailConfig {
  return {
    factory: { name: "ghostrail", baseBranch: "main" },
    source: {
      kind: SOURCE_KIND,
      project: "TJ",
      eligible: { state: "ready", labels: ["ghostrail"], unassigned: true },
    },
    agent: {
      kind: "claude-code",
      prompt: "./prompt.md",
      allowedTools: ["Edit", "Bash"],
    },
    backend: { kind: BACKEND_KIND },
    gate: { commands: overrides.gateCommands ?? ["pnpm test", "pnpm lint"] },
    guardrails: {
      maxItemsPerRun: overrides.maxItemsPerRun ?? 3,
      budgetUsdPerItem: 5,
      timeoutMs: 1_800_000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 7_200_000,
    },
    output: { openPr: overrides.openPr ?? true, autoMerge: false },
  };
}

interface DepsOptions {
  lockAcquired?: boolean;
  eligible?: WorkItem[];
  claim?: (it: WorkItem) => boolean;
  provision?: (it: WorkItem) => Workspace;
  agent?: (ctx: { item: WorkItem; workspace: Workspace }) => AgentOutcome;
  gate?: (workspace: Workspace) => GateResult;
  pr?: PullRequest;
}

function makeDeps(opts: DepsOptions = {}) {
  const lockAcquired = opts.lockAcquired ?? true;
  const eligible = opts.eligible ?? [item("A")];
  const claimFn = opts.claim ?? (() => true);
  const provisionFn = opts.provision ?? ((it: WorkItem) => makeWorkspace(it));
  const agentFn = opts.agent ?? (() => ({ status: "noop" as const }) satisfies AgentOutcome);
  const gateFn = opts.gate ?? (() => ({ passed: true, steps: [] }) satisfies GateResult);
  const pr: PullRequest = opts.pr ?? {
    number: 7,
    url: "https://example.test/pr/7",
  };

  const acquire = vi.fn<() => Promise<boolean>>(async () => lockAcquired);
  const release = vi.fn<() => Promise<void>>(async () => {});
  const lock: Lock = { acquire, release };

  const listEligible = vi.fn<() => Promise<WorkItem[]>>(async () => eligible);
  const claim = vi.fn<(it: WorkItem) => Promise<boolean>>(async (it) => claimFn(it));
  const comment = vi.fn<(it: WorkItem, body: string) => Promise<void>>(async () => {});
  const reassignToHuman = vi.fn<(it: WorkItem) => Promise<void>>(async () => {});
  const reset = vi.fn<(it: WorkItem) => Promise<void>>(async () => {});
  const source: Source = {
    listEligible,
    claim,
    comment,
    reassignToHuman,
    reset,
  };

  const provision = vi.fn<(it: WorkItem, baseBranch: string) => Promise<Workspace>>(async (it) =>
    provisionFn(it),
  );
  const teardown = vi.fn<(workspace: Workspace) => Promise<void>>(async () => {});
  const backend: Backend = { provision, teardown };

  const run = vi.fn<(ctx: { item: WorkItem; workspace: Workspace }) => Promise<AgentOutcome>>(
    async (ctx) => agentFn(ctx),
  );
  const agent: Agent = { run };

  const gateRun = vi.fn<(workspace: Workspace) => Promise<GateResult>>(async (ws) => gateFn(ws));
  const gate: Gate = { run: gateRun };

  const openPullRequest = vi.fn<
    (it: WorkItem, workspace: Workspace, summary: string) => Promise<PullRequest>
  >(async () => pr);
  const publisher: Publisher = { openPullRequest };

  // Structural check: TypeScript verifies each fake satisfies its port here.
  const deps: LoopDeps = { source, backend, agent, gate, publisher, lock };

  return {
    deps,
    pr,
    spies: {
      acquire,
      release,
      listEligible,
      claim,
      comment,
      reassignToHuman,
      reset,
      provision,
      teardown,
      run,
      gateRun,
      openPullRequest,
    },
  };
}

/** First invocation order number of a spy, for asserting relative call order. */
function firstCall(spy: { mock: { invocationCallOrder: number[] } }): number {
  const n = spy.mock.invocationCallOrder[0];
  if (n === undefined) throw new Error("spy was not called");
  return n;
}

// ---------------------------------------------------------------------------

describe("runTick — locking", () => {
  it("does nothing when the lock is already held", async () => {
    const { deps, spies } = makeDeps({ lockAcquired: false });

    const out = await runTick(deps, makeConfig());

    expect(out).toEqual({ lockAcquired: false, results: [] });
    expect(spies.acquire).toHaveBeenCalledTimes(1);
    expect(spies.listEligible).not.toHaveBeenCalled();
    expect(spies.release).not.toHaveBeenCalled();
    expect(spies.claim).not.toHaveBeenCalled();
    expect(spies.provision).not.toHaveBeenCalled();
  });

  it("releases the lock exactly once even when an item's agent rejects", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => {
        throw new Error("agent exploded");
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.lockAcquired).toBe(true);
    expect(spies.release).toHaveBeenCalledTimes(1);
  });
});

describe("runTick — discovery and the item cap", () => {
  it("processes at most maxItemsPerRun items, from the front, in order", async () => {
    const eligible = [item("A"), item("B"), item("C"), item("D"), item("E")];
    const { deps, spies } = makeDeps({ eligible });

    const out = await runTick(deps, makeConfig({ maxItemsPerRun: 2 }));

    expect(spies.listEligible).toHaveBeenCalledTimes(1);
    expect(spies.claim).toHaveBeenCalledTimes(2);
    expect(spies.claim.mock.calls[0]?.[0]?.id).toBe("A");
    expect(spies.claim.mock.calls[1]?.[0]?.id).toBe("B");
    expect(out.results.length).toBe(2);
    expect(out.results[0]?.itemId).toBe("A");
    expect(out.results[1]?.itemId).toBe("B");
  });
});

describe("runTick — per-item routing", () => {
  it("skips an item whose claim is lost and touches nothing else for it", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      claim: () => false,
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results.length).toBe(1);
    expect(out.results[0]?.state).toBe("skipped");
    expect(spies.provision).not.toHaveBeenCalled();
    expect(spies.run).not.toHaveBeenCalled();
    expect(spies.teardown).not.toHaveBeenCalled();
  });

  it("routes a noop outcome without opening a PR, but still tears down", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("noop");
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
    // noop is not a failure: no comment, no reset.
    expect(spies.comment).not.toHaveBeenCalled();
    expect(spies.reset).not.toHaveBeenCalled();
  });

  it("routes a blocked outcome to comment -> reassignToHuman -> reset, in that order", async () => {
    const it0 = item("A");
    const questions = "Which database should I use?";
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "blocked", questions }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("blocked");
    expect(spies.comment).toHaveBeenCalledWith(it0, expect.stringContaining(questions));
    expect(spies.reassignToHuman).toHaveBeenCalledWith(it0);
    expect(spies.reset).toHaveBeenCalledWith(it0);
    expect(firstCall(spies.comment)).toBeLessThan(firstCall(spies.reassignToHuman));
    expect(firstCall(spies.reassignToHuman)).toBeLessThan(firstCall(spies.reset));
    expect(spies.teardown).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).not.toHaveBeenCalled();
  });

  it("routes a failed outcome to comment -> reset, without reassigning", async () => {
    const it0 = item("A");
    const err = "compilation error in module X";
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "failed", error: err }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("failed");
    expect(spies.comment).toHaveBeenCalledWith(it0, expect.stringContaining(err));
    expect(spies.reset).toHaveBeenCalledWith(it0);
    expect(spies.reassignToHuman).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).not.toHaveBeenCalled();
  });
});

describe("runTick — gating a done outcome", () => {
  it("fails a done run when a non-empty gate does not pass, and opens no PR", async () => {
    const it0 = item("A");
    const failing: GateResult = {
      passed: false,
      steps: [{ name: "pnpm test", exitCode: 1, durationMs: 42 }],
    };
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "done", summary: "did the work" }),
      gate: () => failing,
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"] }));

    expect(spies.gateRun).toHaveBeenCalledTimes(1);
    expect(spies.gateRun).toHaveBeenCalledWith(makeWorkspace(it0));
    expect(out.results[0]?.state).toBe("failed");
    expect(out.results[0]?.gate?.passed).toBe(false);
    expect(spies.comment).toHaveBeenCalled();
    expect(spies.reset).toHaveBeenCalledWith(it0);
    expect(spies.openPullRequest).not.toHaveBeenCalled();
  });

  it("opens a PR when a non-empty gate passes and openPr is true", async () => {
    const it0 = item("A");
    const passing: GateResult = { passed: true, steps: [] };
    const { deps, spies, pr } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "done", summary: "shipped it" }),
      gate: () => passing,
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"], openPr: true }));

    expect(spies.provision).toHaveBeenCalledWith(it0, "main");
    expect(spies.gateRun).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).toHaveBeenCalledWith(it0, makeWorkspace(it0), "shipped it");
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBe(pr.url);
    expect(out.results[0]?.gate?.passed).toBe(true);
    expect(spies.teardown).toHaveBeenCalledTimes(1);
  });

  it("does not open a PR on a green gate when openPr is false", async () => {
    const it0 = item("A");
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "done", summary: "shipped it" }),
      gate: () => ({ passed: true, steps: [] }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"], openPr: false }));

    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBeUndefined();
  });

  it("skips the gate entirely when gate.commands is empty and still opens a PR", async () => {
    const it0 = item("A");
    const { deps, spies, pr } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "done", summary: "no gate needed" }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: [], openPr: true }));

    expect(spies.gateRun).not.toHaveBeenCalled();
    expect(spies.openPullRequest).toHaveBeenCalledTimes(1);
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBe(pr.url);
  });
});

describe("runTick — errors and safety", () => {
  it("isolates an agent.run rejection: fails that item, tears down, continues", async () => {
    const a = item("A");
    const b = item("B");
    const { deps, spies } = makeDeps({
      eligible: [a, b],
      agent: (ctx) => {
        if (ctx.item.id === "A") throw new Error("agent boom");
        return { status: "noop" };
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results.length).toBe(2);
    expect(out.results[0]?.state).toBe("failed");
    expect(typeof out.results[0]?.error).toBe("string");
    expect((out.results[0]?.error ?? "").length).toBeGreaterThan(0);
    expect(spies.reset).toHaveBeenCalledWith(a);
    // teardown attempted for the provisioned-but-failed item and for B.
    expect(spies.teardown).toHaveBeenCalledWith(makeWorkspace(a));
    expect(spies.teardown).toHaveBeenCalledTimes(2);
    // The second item is still processed, not aborted.
    expect(out.results[1]?.itemId).toBe("B");
    expect(out.results[1]?.state).toBe("noop");
  });

  it("isolates a provision rejection: fails that item, resets, continues", async () => {
    const a = item("A");
    const b = item("B");
    const { deps, spies } = makeDeps({
      eligible: [a, b],
      provision: (it) => {
        if (it.id === "A") throw new Error("provision boom");
        return makeWorkspace(it);
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results.length).toBe(2);
    expect(out.results[0]?.state).toBe("failed");
    expect(typeof out.results[0]?.error).toBe("string");
    expect((out.results[0]?.error ?? "").length).toBeGreaterThan(0);
    expect(spies.reset).toHaveBeenCalledWith(a);
    // The agent never ran for A (provision threw first) but did for B.
    expect(spies.run).toHaveBeenCalledTimes(1);
    expect(spies.run.mock.calls[0]?.[0]?.item.id).toBe("B");
    expect(out.results[1]?.itemId).toBe("B");
    expect(out.results[1]?.state).toBe("noop");
  });

  it("never merges: a green run ends at an opened PR and no port exposes merge", async () => {
    const it0 = item("A");
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "done", summary: "green" }),
      gate: () => ({ passed: true, steps: [] }),
    });
    const config = makeConfig({ gateCommands: [], openPr: true });

    const out = await runTick(deps, config);

    expect(out.results[0]?.state).toBe("done");
    expect(spies.openPullRequest).toHaveBeenCalledTimes(1);
    expect(config.output.autoMerge).toBe(false);
    // No port in the facade offers a merge affordance.
    expect(deps.source).not.toHaveProperty("merge");
    expect(deps.backend).not.toHaveProperty("merge");
    expect(deps.agent).not.toHaveProperty("merge");
    expect(deps.gate).not.toHaveProperty("merge");
    expect(deps.publisher).not.toHaveProperty("merge");
    expect(deps.lock).not.toHaveProperty("merge");
  });
});

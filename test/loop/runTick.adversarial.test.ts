import { describe, expect, it, vi } from "vitest";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";

// ---------------------------------------------------------------------------
// Adversarial suite for runTick, authored from test/specs/runTick.md ONLY.
//
// The engine implementation body was never opened. Every port here is a
// hand-built fake whose behavior is dictated by the routing spec, and the
// oracle for each assertion comes from the spec text, not from observed code.
//
// The port/config shapes come from the task's stated contracts. Fakes are
// assembled and cast through `unknown` to LoopDeps / GhostrailConfig so the
// runtime object shape (not a guessed compile-time surface) is what the engine
// consumes. Assertions never inspect the implementation.
// ---------------------------------------------------------------------------

type WorkItem = { id: string; title: string; url?: string };
// Superset workspace: carries every field named across the backend contract so
// whichever field the engine threads through is present at runtime.
type Workspace = {
  id: string;
  backend: string;
  ref: string;
  branch: string;
  dir: string;
};
type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
};
type AgentOutcome =
  | { status: "done"; summary: string }
  | { status: "blocked"; questions: string }
  | { status: "failed"; error: string }
  | { status: "noop" };
type GateResult = {
  passed: boolean;
  steps: { name: string; exitCode: number; durationMs: number }[];
};

const dummyExec: ExecResult = {
  exitCode: 0,
  stdout: "",
  stderr: "",
  durationMs: 0,
  timedOut: false,
};

function makeWorkspace(it: WorkItem): Workspace {
  return {
    id: `ws-${it.id}`,
    backend: "fake",
    ref: `ref-${it.id}`,
    branch: `ghostrail/${it.id}`,
    dir: `/ws/${it.id}`,
  };
}

function item(id: string, title = `Item ${id}`): WorkItem {
  return { id, title };
}

interface ConfigOverrides {
  gateCommands?: string[];
  openPr?: boolean;
  maxItemsPerRun?: number;
}

function makeConfig(overrides: ConfigOverrides = {}): GhostrailConfig {
  const config = {
    factory: { name: "ghostrail", baseBranch: "main" },
    source: {
      kind: "github",
      team: "TJ",
      eligible: { state: "ready", labels: ["ghostrail"] },
    },
    agent: {
      kind: "claude-code",
      prompt: "./prompt.md",
      allowedTools: ["Edit", "Bash"],
    },
    backend: { kind: "fake" },
    gate: { commands: overrides.gateCommands ?? ["pnpm test"] },
    guardrails: {
      maxItemsPerRun: overrides.maxItemsPerRun ?? 3,
      budgetUsdPerItem: 5,
      timeoutMs: 1_800_000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 7_200_000,
      concurrency: 1,
    },
    output: { openPr: overrides.openPr ?? true, autoMerge: false },
  };
  return config as unknown as GhostrailConfig;
}

interface DepsOptions {
  lockAcquired?: boolean;
  eligible?: WorkItem[];
  claim?: (it: WorkItem) => boolean;
  // The engine calls provision(spec) where spec is { repoPath, baseBranch,
  // branch } — the work item is NOT passed. So provision overrides key off the
  // zero-based call index (item order is preserved by the engine).
  provision?: (callIndex: number) => Workspace;
  agent?: (ctx: { item: WorkItem; workspace: Workspace }) => AgentOutcome;
  gate?: (workspace: Workspace) => GateResult;
}

const defaultWorkspace: Workspace = makeWorkspace(item("ws"));

function makeDeps(opts: DepsOptions = {}) {
  const lockAcquired = opts.lockAcquired ?? true;
  const eligible = opts.eligible ?? [item("A")];
  const claimFn = opts.claim ?? (() => true);
  const provisionFn = opts.provision ?? ((): Workspace => defaultWorkspace);
  const agentFn = opts.agent ?? ((): AgentOutcome => ({ status: "done", summary: "did the work" }));
  const gateFn = opts.gate ?? ((): GateResult => ({ passed: true, steps: [] }));
  const prResult = { number: 7, url: "https://example.test/pr/7" };

  const acquire = vi.fn(async () => lockAcquired);
  const release = vi.fn(async () => {});

  const listEligible = vi.fn(async () => eligible);
  const claim = vi.fn(async (it: WorkItem) => claimFn(it));
  const comment = vi.fn(async (_it: WorkItem, _body: string) => {});
  const reassignToHuman = vi.fn(async (_it: WorkItem) => {});
  const reset = vi.fn(async (_it: WorkItem) => {});

  // The engine calls provision + teardown; exec/stream exist but must not be
  // invoked by the loop itself.
  let provisionCall = 0;
  const provision = vi.fn(async (_spec: unknown) => provisionFn(provisionCall++));
  const exec = vi.fn(async () => dummyExec);
  const stream = vi.fn(async () => dummyExec);
  const teardown = vi.fn(async (_ws: Workspace) => {});

  const run = vi.fn(async (ctx: { item: WorkItem; workspace: Workspace }) => agentFn(ctx));
  const gateRun = vi.fn(async (ws: Workspace) => gateFn(ws));
  const openPullRequest = vi.fn(
    async (_it: WorkItem, _ws: Workspace, _summary: string) => prResult,
  );

  const deps = {
    repoPath: "/repo",
    source: { listEligible, claim, comment, reassignToHuman, reset },
    backend: { kind: "fake", provision, exec, stream, teardown },
    agent: { run },
    gate: { run: gateRun },
    publisher: { openPullRequest },
    lock: { acquire, release },
  } as unknown as LoopDeps;

  return {
    deps,
    prResult,
    spies: {
      acquire,
      release,
      listEligible,
      claim,
      comment,
      reassignToHuman,
      reset,
      provision,
      exec,
      stream,
      teardown,
      run,
      gateRun,
      openPullRequest,
    },
  };
}

/** First invocation order of a spy, for asserting relative call ordering. */
function firstCall(spy: { mock: { invocationCallOrder: number[] } }): number {
  const n = spy.mock.invocationCallOrder[0];
  if (n === undefined) throw new Error("spy was not called");
  return n;
}

/**
 * Locate the base-branch VALUE handed to provision, robust to whether the engine
 * calls provision(spec) or provision(item, baseBranch). The value must equal
 * config.factory.baseBranch regardless of argument packaging.
 */
function baseBranchValues(callArgs: unknown[] | undefined): unknown[] {
  if (!callArgs) return [];
  return callArgs.map((a) =>
    a && typeof a === "object" && "baseBranch" in (a as Record<string, unknown>)
      ? (a as Record<string, unknown>).baseBranch
      : a,
  );
}

// ---------------------------------------------------------------------------

describe("runTick — locking", () => {
  it("lock not acquired: nothing runs, no listEligible, no release", async () => {
    const { deps, spies } = makeDeps({ lockAcquired: false });

    const out = await runTick(deps, makeConfig());

    expect(out.lockAcquired).toBe(false);
    expect(out.results).toEqual([]);
    expect(spies.acquire).toHaveBeenCalledTimes(1);
    expect(spies.listEligible).not.toHaveBeenCalled();
    expect(spies.claim).not.toHaveBeenCalled();
    expect(spies.provision).not.toHaveBeenCalled();
    expect(spies.release).not.toHaveBeenCalled();
  });

  it("lock acquired: release called exactly once even when provision rejects mid-run", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      provision: () => {
        throw new Error("provision exploded");
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.lockAcquired).toBe(true);
    expect(spies.release).toHaveBeenCalledTimes(1);
  });

  it("lock acquired: release called exactly once even when agent.run rejects", async () => {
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
    expect(out.results.length).toBe(2);
    expect(out.results.map((r) => r.itemId)).toEqual(["A", "B"]);
    expect(spies.claim).toHaveBeenCalledTimes(2);
    expect(spies.claim.mock.calls[0]?.[0]?.id).toBe("A");
    expect(spies.claim.mock.calls[1]?.[0]?.id).toBe("B");
  });
});

describe("runTick — per-item routing", () => {
  it("claim lost: state skipped, no provision, no agent, no teardown", async () => {
    const { deps, spies } = makeDeps({ eligible: [item("A")], claim: () => false });

    const out = await runTick(deps, makeConfig());

    expect(out.results.length).toBe(1);
    expect(out.results[0]?.itemId).toBe("A");
    expect(out.results[0]?.state).toBe("skipped");
    expect(spies.provision).not.toHaveBeenCalled();
    expect(spies.run).not.toHaveBeenCalled();
    expect(spies.teardown).not.toHaveBeenCalled();
  });

  it("noop outcome: comment -> reassignToHuman, no reset, state noop, no PR", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("noop");
    expect(out.results[0]?.prUrl).toBeUndefined();
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
    // A noop leaves the item open, so it is handed to a person rather than left
    // claimed by the bot. It is not a failure, so it is never reset: that would
    // re-queue it and the next tick would noop again, indefinitely.
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.reassignToHuman).toHaveBeenCalledTimes(1);
    expect(spies.reset).not.toHaveBeenCalled();
  });

  it("noop reason reaches the tracker comment and the result summary", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "noop", reason: "the work already shipped in 33fc644" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.summary).toBe("the work already shipped in 33fc644");
    expect(spies.comment.mock.calls[0]?.[1]).toContain("the work already shipped in 33fc644");
  });

  it("noop without a reason says so rather than commenting an empty explanation", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.summary).toBeUndefined();
    expect(spies.comment.mock.calls[0]?.[1]).toMatch(/no reason/i);
  });

  it("blocked outcome: comment -> reassignToHuman, no reset, state blocked, no PR", async () => {
    const it0 = item("A");
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "blocked", questions: "Which database?" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("blocked");
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.reassignToHuman).toHaveBeenCalledTimes(1);
    // blocked hands the issue to a human and leaves it there: no reset/unassign.
    expect(spies.reset).not.toHaveBeenCalled();
    expect(firstCall(spies.comment)).toBeLessThan(firstCall(spies.reassignToHuman));
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
  });

  it("failed outcome: comment -> reset, no reassign, state failed, no PR", async () => {
    const it0 = item("A");
    const { deps, spies } = makeDeps({
      eligible: [it0],
      agent: () => ({ status: "failed", error: "compilation error" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("failed");
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(spies.reassignToHuman).not.toHaveBeenCalled();
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
  });
});

describe("runTick — gating a done outcome", () => {
  it("done + non-empty gate that fails: gate run, comment + reset, state failed, gate populated, no PR", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "done", summary: "did the work" }),
      gate: () => ({ passed: false, steps: [{ name: "pnpm test", exitCode: 1, durationMs: 42 }] }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"] }));

    expect(spies.gateRun).toHaveBeenCalledTimes(1);
    expect(out.results[0]?.state).toBe("failed");
    expect(out.results[0]?.gate).toBeDefined();
    expect(out.results[0]?.gate?.passed).toBe(false);
    expect(out.results[0]?.prUrl).toBeUndefined();
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(spies.teardown).toHaveBeenCalledTimes(1);
  });

  it("done + gate passes + openPr true: publisher called, state done, prUrl set, gate populated", async () => {
    const { deps, spies, prResult } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "done", summary: "shipped it" }),
      gate: () => ({ passed: true, steps: [] }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"], openPr: true }));

    expect(spies.gateRun).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).toHaveBeenCalledTimes(1);
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBe(prResult.url);
    expect(out.results[0]?.gate).toBeDefined();
    expect(out.results[0]?.gate?.passed).toBe(true);
    expect(spies.teardown).toHaveBeenCalledTimes(1);

    // provision receives the configured base branch as its value, whatever the arg packaging.
    expect(baseBranchValues(spies.provision.mock.calls[0])).toContain("main");
  });

  it("done + gate passes + openPr false: no PR, state done, gate populated, no prUrl", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "done", summary: "shipped it" }),
      gate: () => ({ passed: true, steps: [] }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: ["pnpm test"], openPr: false }));

    expect(spies.gateRun).toHaveBeenCalledTimes(1);
    expect(spies.openPullRequest).not.toHaveBeenCalled();
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBeUndefined();
    expect(out.results[0]?.gate).toBeDefined();
  });

  it("done + EMPTY gate.commands + openPr true: gate NOT run, publisher called, state done, prUrl set", async () => {
    const { deps, spies, prResult } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "done", summary: "no gate needed" }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: [], openPr: true }));

    expect(spies.gateRun).not.toHaveBeenCalled();
    expect(spies.openPullRequest).toHaveBeenCalledTimes(1);
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBe(prResult.url);
  });
});

describe("runTick — errors and safety", () => {
  it("agent.run throws for one item: that item failed with an error string, teardown attempted, second item still processed", async () => {
    const a = item("A");
    const b = item("B");
    const { deps, spies } = makeDeps({
      eligible: [a, b],
      agent: (ctx) => {
        if (ctx.item.id === "A") throw new Error("agent boom");
        return { status: "noop" };
      },
    });

    const out = await runTick(deps, makeConfig({ maxItemsPerRun: 2 }));

    expect(out.results.length).toBe(2);
    expect(out.results.map((r) => r.itemId)).toEqual(["A", "B"]);

    expect(out.results[0]?.state).toBe("failed");
    expect(typeof out.results[0]?.error).toBe("string");
    expect((out.results[0]?.error ?? "").length).toBeGreaterThan(0);

    // reset attempted for the thrown item.
    expect(spies.reset).toHaveBeenCalledTimes(1);
    // teardown attempted after the throw (workspace was provisioned) AND for item B.
    expect(spies.teardown).toHaveBeenCalledTimes(2);

    // The second item is still fully processed, not aborted.
    expect(out.results[1]?.state).toBe("noop");
    // release still happens exactly once for the whole tick.
    expect(spies.release).toHaveBeenCalledTimes(1);
  });

  it("provision throws for one item: that item failed with an error string, second item still processed", async () => {
    const a = item("A");
    const b = item("B");
    const { deps, spies } = makeDeps({
      eligible: [a, b],
      provision: (callIndex) => {
        if (callIndex === 0) throw new Error("provision boom");
        return makeWorkspace(b);
      },
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig({ maxItemsPerRun: 2 }));

    expect(out.results.length).toBe(2);
    expect(out.results[0]?.state).toBe("failed");
    expect(typeof out.results[0]?.error).toBe("string");
    expect((out.results[0]?.error ?? "").length).toBeGreaterThan(0);
    expect(spies.reset).toHaveBeenCalledTimes(1);

    // The agent never ran for A (provision threw first) but did run for B.
    expect(spies.run).toHaveBeenCalledTimes(1);
    expect(spies.run.mock.calls[0]?.[0]?.item.id).toBe("B");
    expect(out.results[1]?.itemId).toBe("B");
    expect(out.results[1]?.state).toBe("noop");
  });

  it("never merges: a green run ends at an opened PR and no port exposes a merge affordance", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A")],
      agent: () => ({ status: "done", summary: "green" }),
      gate: () => ({ passed: true, steps: [] }),
    });

    const out = await runTick(deps, makeConfig({ gateCommands: [], openPr: true }));

    expect(out.results[0]?.state).toBe("done");
    expect(spies.openPullRequest).toHaveBeenCalledTimes(1);

    // No port in the injected surface offers a merge call.
    const surface = deps as unknown as Record<string, Record<string, unknown>>;
    for (const port of ["source", "backend", "agent", "gate", "publisher", "lock"]) {
      expect(surface[port]).toBeDefined();
      expect(surface[port]?.merge).toBeUndefined();
    }
  });
});

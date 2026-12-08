import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { COMMENTS_PATH } from "../../src/loop/comments.js";
import type { Agent, AgentOutcome, Lock, TriageSource } from "../../src/loop/ports.js";
import { REDACTION } from "../../src/secrets/redact.js";
import type { RunEvent } from "../../src/store/index.js";
import type { TriageResult } from "../../src/triage/apply.js";
import { TRIAGE_PLAN_PATH, type TriageDeps, triageTick } from "../../src/triage/engine.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

/** Config mirrors emit.test.ts's makeConfig, plus a triage stage. */
function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: ["pnpm test"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
    triage: { prompt: "prompts/triage.md", eligible: { labels: [] } },
  };
}

/** A config with no triage stage set (for the "requires triage" contract). */
function makeConfigNoTriage(): GhostrailConfig {
  const cfg = makeConfig();
  cfg.triage = undefined;
  return cfg;
}

/**
 * A backend whose exec returns the given plan text for reads of TRIAGE_PLAN_PATH
 * and a generic ok result otherwise. provision returns a Workspace; stream and
 * teardown are stubs. All are vi.fn so callers can assert on them.
 */
function makeBackend(planStdout: string): Backend {
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[]): Promise<ExecResult> => {
    if (
      (command.length === 2 && command[0] === "cat" && command[1] === TRIAGE_PLAN_PATH) ||
      (command[0] === "sh" && command[1] === "-c" && command[4] === TRIAGE_PLAN_PATH)
    ) {
      return { exitCode: 0, stdout: planStdout, stderr: "", durationMs: 1, timedOut: false };
    }
    return ok;
  });
  const provision = vi.fn(
    async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: "w",
      backend: "fake",
      ref: "/w",
      branch: spec.branch,
    }),
  );
  const teardown = vi.fn(async (_ws: Workspace) => {});
  return {
    kind: "fake",
    provision,
    exec,
    stream: vi.fn(async () => ok),
    teardown,
  };
}

/** A recording TriageSource with one eligible item and configurable claim result. */
function makeSource(opts?: { claim?: boolean }): TriageSource {
  let subCount = 0;
  return {
    listEligible: vi.fn(async () => [{ id: "TJ-1", title: "Bug" }]),
    listSubIssues: vi.fn(async () => []),
    claim: vi.fn(async () => opts?.claim ?? true),
    comment: vi.fn(async () => {}),
    listComments: vi.fn(async () => []),
    reassignToHuman: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    createSubIssue: vi.fn(async (_parent, spec) => {
      subCount += 1;
      return { id: `SUB-${subCount}`, title: spec.title };
    }),
    linkBlockedBy: vi.fn(async () => {}),
    markDecomposed: vi.fn(async () => {}),
  };
}

function makeAgent(outcome: AgentOutcome): Agent {
  return { run: vi.fn(async () => outcome) };
}

function makeLock(acquired: boolean): Lock {
  return { acquire: vi.fn(async () => acquired), release: vi.fn(async () => {}) };
}

function makeDeps(over: Partial<TriageDeps>): TriageDeps {
  return {
    repoPath: "/repo",
    source: over.source ?? makeSource(),
    backend: over.backend ?? makeBackend(""),
    agent: over.agent ?? makeAgent({ status: "done", summary: "ok" }),
    lock: over.lock ?? makeLock(true),
    ...over,
  };
}

describe("triageTick", () => {
  it("throws when config.triage is not set", async () => {
    const deps = makeDeps({});
    await expect((async () => await triageTick(deps, makeConfigNoTriage()))()).rejects.toThrow();
  });

  it("returns { lockAcquired: false, results: [] } and does nothing when the lock is not acquired", async () => {
    const source = makeSource();
    const backend = makeBackend("");
    const deps = makeDeps({ source, backend, lock: makeLock(false) });

    const result = await triageTick(deps, makeConfig());

    expect(result).toEqual({ lockAcquired: false, results: [] });
    expect(source.listEligible).not.toHaveBeenCalled();
    expect(backend.provision).not.toHaveBeenCalled();
  });

  it("splits on a valid split plan: creates a sub-issue per entry and tears down", async () => {
    const source = makeSource();
    const plan = JSON.stringify({
      status: "split",
      subIssues: [{ title: "Part A" }, { title: "Part B", dependsOn: [0] }],
    });
    const backend = makeBackend(plan);
    const deps = makeDeps({
      source,
      backend,
      agent: makeAgent({ status: "done", summary: "planned" }),
    });

    const result = await triageTick(deps, makeConfig());

    expect(result.lockAcquired).toBe(true);
    expect(result.results).toHaveLength(1);
    const r = result.results[0] as TriageResult;
    expect(r.itemId).toBe("TJ-1");
    expect(r.state).toBe("split");
    expect(r.createdIds).toHaveLength(2);
    expect(source.createSubIssue).toHaveBeenCalledTimes(2);
    expect(backend.teardown).toHaveBeenCalled();
  });

  it("marks decomposed on a valid noop plan and creates no sub-issues", async () => {
    const source = makeSource();
    const backend = makeBackend(JSON.stringify({ status: "noop" }));
    const deps = makeDeps({
      source,
      backend,
      agent: makeAgent({ status: "done", summary: "atomic" }),
    });

    const result = await triageTick(deps, makeConfig());

    const r = result.results[0] as TriageResult;
    expect(r.state).toBe("noop");
    expect(source.markDecomposed).toHaveBeenCalled();
    expect(source.createSubIssue).not.toHaveBeenCalled();
  });

  it("fails and resets when the plan file is empty (no plan written)", async () => {
    const source = makeSource();
    const backend = makeBackend("   ");
    const deps = makeDeps({
      source,
      backend,
      agent: makeAgent({ status: "done", summary: "done but no plan" }),
    });

    const result = await triageTick(deps, makeConfig());

    const r = result.results[0] as TriageResult;
    expect(r.state).toBe("failed");
    expect(source.reset).toHaveBeenCalled();
    expect(source.createSubIssue).not.toHaveBeenCalled();
  });

  it("fails and resets when the plan file is invalid JSON", async () => {
    const source = makeSource();
    const backend = makeBackend("not json at all {{{");
    const deps = makeDeps({
      source,
      backend,
      agent: makeAgent({ status: "done", summary: "done but garbage plan" }),
    });

    const result = await triageTick(deps, makeConfig());

    const r = result.results[0] as TriageResult;
    expect(r.state).toBe("failed");
    expect(source.reset).toHaveBeenCalled();
    expect(source.createSubIssue).not.toHaveBeenCalled();
  });

  it("routes a blocked agent to noop and reassigns to a human", async () => {
    const source = makeSource();
    const backend = makeBackend("");
    const deps = makeDeps({
      source,
      backend,
      agent: makeAgent({ status: "blocked", questions: "need a decision" }),
    });

    const result = await triageTick(deps, makeConfig());

    const r = result.results[0] as TriageResult;
    expect(r.state).toBe("noop");
    expect(source.reassignToHuman).toHaveBeenCalled();
  });

  it("returns noop and never provisions when claim returns false", async () => {
    const source = makeSource({ claim: false });
    const backend = makeBackend("");
    const deps = makeDeps({ source, backend });

    const result = await triageTick(deps, makeConfig());

    const r = result.results[0] as TriageResult;
    expect(r.itemId).toBe("TJ-1");
    expect(r.state).toBe("noop");
    expect(backend.provision).not.toHaveBeenCalled();
  });

  it("writes the comment thread to the workspace before the agent runs", async () => {
    const source = makeSource();
    source.listComments = vi.fn(async () => [
      {
        author: "ghostrail",
        body: "should this split by seam?",
        createdAt: "2026-01-01T00:00:00Z",
      },
      { author: "alice", body: "yes, one sub-issue per seam", createdAt: "2026-01-02T00:00:00Z" },
    ]);
    const backend = makeBackend(JSON.stringify({ status: "noop" }));
    const deps = makeDeps({ source, backend });

    await triageTick(deps, makeConfig());

    expect(source.listComments).toHaveBeenCalledTimes(1);
    const exec = backend.exec as unknown as ReturnType<typeof vi.fn>;
    const writeCall = exec.mock.calls.find(
      (call: unknown[]) =>
        Array.isArray(call[1]) && (call[1] as string[]).join(" ").includes(COMMENTS_PATH),
    );
    expect(writeCall).toBeDefined();
  });

  it("writes nothing when the item has no comments", async () => {
    const source = makeSource();
    const backend = makeBackend(JSON.stringify({ status: "noop" }));
    const deps = makeDeps({ source, backend });

    await triageTick(deps, makeConfig());

    const exec = backend.exec as unknown as ReturnType<typeof vi.fn>;
    const writeCall = exec.mock.calls.find(
      (call: unknown[]) =>
        Array.isArray(call[1]) && (call[1] as string[]).join(" ").includes(COMMENTS_PATH),
    );
    expect(writeCall).toBeUndefined();
  });

  it("reads the triage plan with symlink rejection, 1 MiB byte cap, forwardEnv: false, and explicit timeout", async () => {
    const source = makeSource();
    const backend = makeBackend(JSON.stringify({ status: "noop" }));
    const deps = makeDeps({ source, backend });

    await triageTick(deps, makeConfig());

    const exec = backend.exec as unknown as ReturnType<typeof vi.fn>;
    const readCall = exec.mock.calls.find(
      (call: unknown[]) =>
        Array.isArray(call[1]) &&
        call[1][0] === "sh" &&
        call[1][1] === "-c" &&
        call[1][4] === TRIAGE_PLAN_PATH,
    );
    expect(readCall).toBeDefined();
    const script = (readCall?.[1] as string[])[2] ?? "";
    expect(script).toContain("[ ! -L");
    expect(script).toContain("[ -f");
    expect(script).toContain("head -c 1048576");
    expect(readCall?.[2]).toEqual({ timeoutMs: 10_000, forwardEnv: false });
  });

  it("stops starting new triage items once maxCostUsdPerRun is exhausted", async () => {
    const source = makeSource();
    source.listEligible = vi.fn(async () => [
      { id: "TJ-1", title: "First" },
      { id: "TJ-2", title: "Second" },
      { id: "TJ-3", title: "Third" },
    ]);
    const backend = makeBackend(JSON.stringify({ status: "noop" }));
    const agentRun = vi
      .fn<Agent["run"]>()
      .mockResolvedValueOnce({ status: "done", summary: "first", costUsd: 3 })
      .mockResolvedValueOnce({ status: "done", summary: "second", costUsd: 2.5 })
      .mockResolvedValueOnce({ status: "done", summary: "third", costUsd: 1 });
    const deps = makeDeps({ source, backend, agent: { run: agentRun } });
    const config = makeConfig();
    config.guardrails.maxItemsPerRun = 3;
    config.guardrails.maxCostUsdPerRun = 5;
    config.guardrails.concurrency = 1;

    const result = await triageTick(deps, config);

    expect(result.lockAcquired).toBe(true);
    expect(result.results).toEqual([
      { itemId: "TJ-1", state: "noop" },
      { itemId: "TJ-2", state: "noop" },
      { itemId: "TJ-3", state: "noop" },
    ]);
    expect(agentRun).toHaveBeenCalledTimes(2);
    expect(source.claim).toHaveBeenCalledTimes(2);
  });

  it("redacts secrets from blocked questions, failed errors, caught errors, and triage plans", async () => {
    const SECRET = "lin_api_superSecretTriageKey12345";

    // 1. Blocked agent questions
    {
      const source = makeSource();
      const events: RunEvent[] = [];
      const deps = makeDeps({
        source,
        agent: makeAgent({ status: "blocked", questions: `Need ${SECRET} to clarify` }),
        events: { emit: async (e) => void events.push(e) },
        secrets: [SECRET],
      });

      await triageTick(deps, makeConfig());

      const commentCall = (source.comment as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(commentCall?.[1]).not.toContain(SECRET);
      expect(commentCall?.[1]).toContain(REDACTION);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    }

    // 2. Failed agent error
    {
      const source = makeSource();
      const events: RunEvent[] = [];
      const deps = makeDeps({
        source,
        agent: makeAgent({ status: "failed", error: `crashed with ${SECRET}` }),
        events: { emit: async (e) => void events.push(e) },
        secrets: [SECRET],
      });

      const tick = await triageTick(deps, makeConfig());

      const commentCall = (source.comment as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(commentCall?.[1]).not.toContain(SECRET);
      expect(commentCall?.[1]).toContain(REDACTION);
      expect(tick.results[0]?.error).not.toContain(SECRET);
      expect(tick.results[0]?.error).toContain(REDACTION);

      const outcome = events.find((e) => e.type === "outcome");
      expect(outcome).toBeDefined();
      expect(JSON.stringify(outcome)).not.toContain(SECRET);
      expect(JSON.stringify(outcome)).toContain(REDACTION);
    }

    // 3. Thrown exception during triage
    {
      const source = makeSource();
      const events: RunEvent[] = [];
      const deps = makeDeps({
        source,
        agent: {
          run: vi.fn(async () => {
            throw new Error(`boom with ${SECRET}`);
          }),
        },
        events: { emit: async (e) => void events.push(e) },
        secrets: [SECRET],
      });

      const tick = await triageTick(deps, makeConfig());

      expect(tick.results[0]?.error).not.toContain(SECRET);
      expect(tick.results[0]?.error).toContain(REDACTION);
      const outcome = events.find((e) => e.type === "outcome");
      expect(outcome).toBeDefined();
      expect(JSON.stringify(outcome)).not.toContain(SECRET);
      expect(JSON.stringify(outcome)).toContain(REDACTION);
    }

    // 4. Split plan with secret in reason, title, and description
    {
      const source = makeSource();
      const planJson = JSON.stringify({
        status: "split",
        reason: `split note with ${SECRET}`,
        subIssues: [
          {
            title: `Fix leak of ${SECRET}`,
            description: `Details containing ${SECRET}`,
          },
        ],
      });
      const deps = makeDeps({
        source,
        backend: makeBackend(planJson),
        secrets: [SECRET],
      });

      await triageTick(deps, makeConfig());

      const createCall = (source.createSubIssue as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(createCall?.[1]?.title).not.toContain(SECRET);
      expect(createCall?.[1]?.title).toContain(REDACTION);
      expect(createCall?.[1]?.description).not.toContain(SECRET);
      expect(createCall?.[1]?.description).toContain(REDACTION);

      const commentCall = (source.comment as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(commentCall?.[1]).not.toContain(SECRET);
      expect(commentCall?.[1]).toContain(REDACTION);
    }
  });
});

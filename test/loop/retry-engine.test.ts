import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, type RetryContext, type WorkItem, runTick } from "../../src/loop/index.js";
import {
  LEARN_RUN_KIND,
  type RunEvent,
  type RunRow,
  TRIAGE_RUN_KIND,
} from "../../src/store/events.js";

// Written from specs/failing-item-backoff.spec.md's discovery-time behavior:
// waiting items are left untouched, give-ups are cheap and unconditional, and
// a failed outcome's `failureKind` reaches the recorded event depending on
// where the failure came from.

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeBackend(overrides: Partial<Backend> = {}): Backend {
  return {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: `w-${spec.branch}`,
      backend: "fake",
      ref: `/w/${spec.branch}`,
      branch: spec.branch,
    }),
    exec: async () => ok,
    stream: async () => ok,
    teardown: async () => {},
    ...overrides,
  };
}

function makeConfig(overrides: Partial<GhostrailConfig["guardrails"]> = {}): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 5,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 1000,
      concurrency: 1,
      maxFailures: 2,
      maxTransientFailures: 2,
      retryBackoffMs: 10_000,
      retryBackoffCapMs: 40_000,
      ...overrides,
    },
    output: {
      openPr: false,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

function failedRow(
  itemId: string,
  finishedAt: number,
  failureKind: "transient" | "persistent",
): RunRow {
  return {
    schemaVersion: 1,
    runId: `run-${itemId}-${finishedAt}`,
    itemId,
    gate: [],
    artifacts: [],
    events: 1,
    state: "failed",
    failureKind,
    startedAt: finishedAt - 10,
    finishedAt,
  };
}

interface Recorder {
  claimed: string[];
  commented: { id: string; body: string }[];
  reassigned: string[];
  reset: string[];
  agentRuns: string[];
  events: RunEvent[];
}

function makeSource(items: WorkItem[], recorder: Recorder) {
  return {
    listEligible: async () => items,
    claim: async (item: WorkItem) => {
      recorder.claimed.push(item.id);
      return true;
    },
    comment: async (item: WorkItem, body: string) => {
      recorder.commented.push({ id: item.id, body });
    },
    reassignToHuman: async (item: WorkItem) => {
      recorder.reassigned.push(item.id);
    },
    listComments: async () => [],
    reset: async (item: WorkItem) => {
      recorder.reset.push(item.id);
    },
  };
}

function makeRecorder(): Recorder {
  return { claimed: [], commented: [], reassigned: [], reset: [], agentRuns: [], events: [] };
}

describe("runTick — backoff and give-up at discovery time", () => {
  it("with no history reader, claims every eligible item exactly as before (backward compatible default)", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      // `history` deliberately omitted.
    };

    const out = await runTick(deps, makeConfig());
    expect(out.results.map((r) => r.itemId)).toEqual(["TJ-1"]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
  });

  it("a waiting item (backoff not elapsed) is left alone: not claimed, not in the results", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [failedRow("TJ-1", now - 1000, "persistent")]; // backoff for attempt 1 is 10_000ms
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig());
    expect(out.results).toEqual([]);
    expect(recorder.claimed).toEqual([]);
    expect(recorder.commented).toEqual([]);
  });

  it("a ready item (backoff elapsed) is claimed and run normally", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [failedRow("TJ-1", now - 20_000, "persistent")]; // backoff for attempt 1 (10_000ms) has elapsed
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig());
    expect(out.results.map((r) => r.itemId)).toEqual(["TJ-1"]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
  });

  it("gives up once the persistent allowance is exhausted: claims once, comments, reassigns, no agent run", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    // max_failures is 2 in makeConfig(); two persistent failures exhausts it.
    const rows = [
      failedRow("TJ-1", now - 100, "persistent"),
      failedRow("TJ-1", now - 200, "persistent"),
    ];
    let agentRan = false;
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async () => {
          agentRan = true;
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    const out = await runTick(deps, makeConfig());
    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.itemId).toBe("TJ-1");
    expect(out.results[0]?.state).toBe("abandoned");
    expect(agentRan).toBe(false);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(recorder.commented).toHaveLength(1);
    expect(recorder.commented[0]?.body).toContain("2 failed run(s)");
    expect(recorder.reassigned).toEqual(["TJ-1"]);
    expect(recorder.reset).toEqual([]);

    const outcomeEvent = recorder.events.find((e) => e.type === "outcome");
    expect(outcomeEvent).toMatchObject({ state: "abandoned" });
    const claimedEvent = recorder.events.find((e) => e.type === "claimed");
    expect(claimedEvent).toMatchObject({ itemId: "TJ-1" });
  });

  it("a give-up row carries the item's tracker url, like every other row (TJ-1653)", async () => {
    const items = [{ id: "TJ-1", title: "one", url: "https://linear.app/x/issue/TJ-1" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 100, "persistent"),
      failedRow("TJ-1", now - 200, "persistent"),
    ];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    await runTick(deps, makeConfig());

    const claimedEvent = recorder.events.find((e) => e.type === "claimed");
    expect(claimedEvent).toMatchObject({
      itemId: "TJ-1",
      url: "https://linear.app/x/issue/TJ-1",
    });
  });

  it("a give-up does not count against max_items_per_run: a ready item is still claimed alongside it", async () => {
    const items = [
      { id: "TJ-1", title: "gives up" },
      { id: "TJ-2", title: "ready" },
    ];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 100, "persistent"),
      failedRow("TJ-1", now - 200, "persistent"),
    ];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig({ maxItemsPerRun: 1 }));
    const states = Object.fromEntries(out.results.map((r) => [r.itemId, r.state]));
    expect(states["TJ-1"]).toBe("abandoned");
    expect(states["TJ-2"]).toBe("noop");
  });

  it("an agent-reported timeout is recorded as a transient failure", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "failed", error: "agent timed out", transient: true }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    await runTick(deps, makeConfig());
    const outcomeEvent = recorder.events.find((e) => e.type === "outcome");
    expect(outcomeEvent).toMatchObject({ state: "failed", failureKind: "transient" });
  });

  it("an agent-reported failure without transient set is recorded as persistent", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "failed", error: "compile error" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    await runTick(deps, makeConfig());
    const outcomeEvent = recorder.events.find((e) => e.type === "outcome");
    expect(outcomeEvent).toMatchObject({ state: "failed", failureKind: "persistent" });
  });

  it("a red gate is recorded as a persistent failure", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: { run: async () => ({ status: "done", summary: "did it" }) },
      gate: {
        run: async () => ({
          passed: false,
          steps: [{ name: "pnpm test", exitCode: 1, durationMs: 1 }],
        }),
      },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    const configWithGate = makeConfig();
    configWithGate.gate.commands = ["pnpm test"];
    await runTick(deps, configWithGate);
    const outcomeEvent = recorder.events.find((e) => e.type === "outcome");
    expect(outcomeEvent).toMatchObject({ state: "failed", failureKind: "persistent" });
  });

  it("a thrown provisioning error is recorded as a transient failure", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend({
        provision: async () => {
          throw new Error("provision boom");
        },
      }),
      agent: { run: async () => ({ status: "noop" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    await runTick(deps, makeConfig());
    const outcomeEvent = recorder.events.find((e) => e.type === "outcome");
    expect(outcomeEvent).toMatchObject({ state: "failed", failureKind: "transient" });
  });

  it("ignores TRIAGE_RUN_KIND rows for failure streaks and retryContext", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    // Two failed triage rows would exhaust maxFailures = 2 if not excluded,
    // and would also leak into retryContext.
    const rows: RunRow[] = [
      {
        ...failedRow("TJ-1", now - 20_000, "persistent"),
        runId: "triage-1",
        kind: TRIAGE_RUN_KIND,
        error: "triage failure 1",
      },
      {
        ...failedRow("TJ-1", now - 1000, "persistent"),
        runId: "triage-2",
        kind: TRIAGE_RUN_KIND,
        error: "triage failure 2",
      },
    ];
    let seenRetryContext: RetryContext | undefined = { attemptNumber: 99, priorAttempts: [] };
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ retryContext }) => {
          seenRetryContext = retryContext;
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig({ maxFailures: 2 }));
    expect(out.results).toEqual([{ itemId: "TJ-1", state: "noop" }]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(seenRetryContext).toBeUndefined();
  });

  it("does not let a newer TRIAGE_RUN_KIND noop row reset a fix-loop failure streak", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows: RunRow[] = [
      failedRow("TJ-1", now - 2000, "persistent"),
      failedRow("TJ-1", now - 1000, "persistent"),
      {
        schemaVersion: 1,
        runId: "triage-noop",
        itemId: "TJ-1",
        kind: TRIAGE_RUN_KIND,
        gate: [],
        artifacts: [],
        events: 1,
        state: "noop",
        startedAt: now - 510,
        finishedAt: now - 500,
      },
    ];
    let agentRan = false;
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async () => {
          agentRan = true;
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig({ maxFailures: 2 }));
    expect(agentRan).toBe(false);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.state).toBe("abandoned");
  });

  it("ignores LEARN_RUN_KIND rows for failure streaks and retryContext", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows: RunRow[] = [
      {
        ...failedRow("TJ-1", now - 20_000, "persistent"),
        runId: "learn-1",
        kind: LEARN_RUN_KIND,
        error: "learn gate failure 1",
      },
      {
        ...failedRow("TJ-1", now - 1000, "persistent"),
        runId: "learn-2",
        kind: LEARN_RUN_KIND,
        error: "learn gate failure 2",
      },
    ];
    let seenRetryContext: RetryContext | undefined = { attemptNumber: 99, priorAttempts: [] };
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ retryContext }) => {
          seenRetryContext = retryContext;
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig({ maxFailures: 2 }));
    expect(out.results).toEqual([{ itemId: "TJ-1", state: "noop" }]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(seenRetryContext).toBeUndefined();
  });

  it("does not let a newer LEARN_RUN_KIND row reset a fix-loop failure streak", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows: RunRow[] = [
      failedRow("TJ-1", now - 2000, "persistent"),
      failedRow("TJ-1", now - 1000, "persistent"),
      {
        schemaVersion: 1,
        runId: "learn-done",
        itemId: "TJ-1",
        kind: LEARN_RUN_KIND,
        gate: [],
        artifacts: [],
        events: 1,
        state: "learned",
        startedAt: now - 510,
        finishedAt: now - 500,
      },
    ];
    let agentRan = false;
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async () => {
          agentRan = true;
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await runTick(deps, makeConfig({ maxFailures: 2 }));
    expect(agentRan).toBe(false);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.state).toBe("abandoned");
  });

  it("does not call reset or emit orphan events when claim() throws during giveUp", async () => {
    const items = [
      { id: "TJ-1", title: "exhausted" },
      { id: "TJ-2", title: "healthy" },
    ];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 200, "persistent"),
      failedRow("TJ-1", now - 100, "persistent"),
    ];
    const baseSource = makeSource(items, recorder);
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        ...baseSource,
        claim: async (item) => {
          if (item.id === "TJ-1") throw new Error("claim 500");
          return baseSource.claim(item);
        },
      },
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "noop" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
      events: { emit: async (e) => void recorder.events.push(e) },
    };

    const out = await runTick(deps, makeConfig({ maxFailures: 2 }));
    expect(out.lockAcquired).toBe(true);
    expect(out.results[0]).toMatchObject({
      itemId: "TJ-1",
      state: "failed",
      error: "claim 500",
      failureKind: "transient",
    });
    expect(out.results[1]).toEqual({ itemId: "TJ-2", state: "noop" });
    expect(recorder.reset).toEqual([]);
    expect(recorder.agentRuns).toEqual(["TJ-2"]);

    // Every emitted event belongs to TJ-2's claimed runId; no orphan outcome for TJ-1.
    const claimedIds = new Set(
      recorder.events.filter((e) => e.type === "claimed").map((e) => e.runId),
    );
    expect(claimedIds.size).toBe(1);
    for (const event of recorder.events) {
      expect(claimedIds.has(event.runId)).toBe(true);
    }
  });
});

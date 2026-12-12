import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import type { TriageSource, WorkItem } from "../../src/loop/ports.js";
import { type RunEvent, type RunRow, TRIAGE_RUN_KIND } from "../../src/store/events.js";
import { type TriageDeps, triageTick } from "../../src/triage/engine.js";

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
    triage: {
      prompt: "prompts/triage.md",
      eligible: { labels: ["triage"] },
    },
  };
}

function failedRow(
  itemId: string,
  finishedAt: number,
  failureKind: "transient" | "persistent",
  kind?: string,
): RunRow {
  return {
    schemaVersion: 1,
    runId: `run-${itemId}-${finishedAt}-${kind ?? "fix"}`,
    itemId,
    ...(kind === undefined ? {} : { kind }),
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

function makeRecorder(): Recorder {
  return { claimed: [], commented: [], reassigned: [], reset: [], agentRuns: [], events: [] };
}

function makeSource(
  items: WorkItem[],
  recorder: Recorder,
  overrides: Partial<TriageSource> = {},
): TriageSource {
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
    listSubIssues: async () => [],
    createSubIssue: async (_parent, spec) => ({ id: "TJ-99", title: spec.title }),
    linkBlockedBy: async () => {},
    markDecomposed: async () => {},
    ...overrides,
  };
}

describe("triageTick retry backoff and give-up", () => {
  it("claims every eligible item when history is omitted", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
    };

    const out = await triageTick(deps, makeConfig());
    expect(out.results).toEqual([{ itemId: "TJ-1", state: "noop" }]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(recorder.agentRuns).toEqual(["TJ-1"]);
  });

  it("skips a waiting item whose triage backoff has not elapsed", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [failedRow("TJ-1", now - 1000, "persistent", TRIAGE_RUN_KIND)];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await triageTick(deps, makeConfig());
    expect(out.results).toEqual([]);
    expect(recorder.claimed).toEqual([]);
    expect(recorder.commented).toEqual([]);
    expect(recorder.agentRuns).toEqual([]);
  });

  it("claims a triage item again once backoff has elapsed", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [failedRow("TJ-1", now - 20_000, "persistent", TRIAGE_RUN_KIND)];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    const out = await triageTick(deps, makeConfig());
    expect(out.results).toEqual([{ itemId: "TJ-1", state: "noop" }]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(recorder.agentRuns).toEqual(["TJ-1"]);
  });

  it("isolates triage streaks from fix-loop failure rows", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    // Two fix-loop failures (kind undefined) would exhaust maxFailures = 2 if not isolated.
    const rows = [
      failedRow("TJ-1", now - 2000, "persistent"),
      failedRow("TJ-1", now - 1000, "persistent"),
    ];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => rows },
    };

    await triageTick(deps, makeConfig());
    expect(recorder.agentRuns).toEqual(["TJ-1"]);
  });

  it("gives up after max_failures persistent triage failures and records an abandoned triage row", async () => {
    const items = [{ id: "TJ-1", title: "one", url: "https://linear.app/tj/issue/TJ-1" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 30_000, "persistent", TRIAGE_RUN_KIND),
      failedRow("TJ-1", now - 10_000, "persistent", TRIAGE_RUN_KIND),
    ];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "should not run" };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: {
        emit: async (event) => {
          recorder.events.push(event);
        },
      },
      history: { listRuns: async () => rows },
    };

    await triageTick(deps, makeConfig({ maxFailures: 2 }));

    expect(recorder.agentRuns).toEqual([]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(recorder.reassigned).toEqual(["TJ-1"]);
    expect(recorder.commented).toHaveLength(1);
    expect(recorder.commented[0]?.body).toContain("2 failed run(s)");

    const claimed = recorder.events.find((e) => e.type === "claimed");
    expect(claimed).toMatchObject({
      type: "claimed",
      itemId: "TJ-1",
      kind: TRIAGE_RUN_KIND,
      url: "https://linear.app/tj/issue/TJ-1",
    });
    const outcome = recorder.events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({
      type: "outcome",
      state: "abandoned",
    });
  });

  it("gives up after max_transient_failures transient triage failures", async () => {
    const items = [{ id: "TJ-1", title: "one" }];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 30_000, "transient", TRIAGE_RUN_KIND),
      failedRow("TJ-1", now - 10_000, "transient", TRIAGE_RUN_KIND),
    ];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "should not run" };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: {
        emit: async (event) => {
          recorder.events.push(event);
        },
      },
      history: { listRuns: async () => rows },
    };

    await triageTick(deps, makeConfig({ maxFailures: 5, maxTransientFailures: 2 }));

    expect(recorder.agentRuns).toEqual([]);
    expect(recorder.claimed).toEqual(["TJ-1"]);
    expect(recorder.reassigned).toEqual(["TJ-1"]);
    expect(recorder.commented[0]?.body).toContain("2 transient");
    const outcome = recorder.events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({ type: "outcome", state: "abandoned" });
  });

  it("records failureKind transient on caught exceptions and persistent on agent or plan failures", async () => {
    const items = [{ id: "TJ-1", title: "one" }];

    // 1. Thrown exception -> transient
    const r1 = makeRecorder();
    await triageTick(
      {
        repoPath: "/repo",
        source: makeSource(items, r1),
        backend: fakeBackend({
          provision: async () => {
            throw new Error("docker unavailable");
          },
        }),
        agent: { run: async () => ({ status: "done", summary: "ok" }) },
        lock: { acquire: async () => true, release: async () => {} },
        events: { emit: async (e) => void r1.events.push(e) },
      },
      makeConfig(),
    );
    expect(r1.events.find((e) => e.type === "outcome")).toMatchObject({
      type: "outcome",
      state: "failed",
      failureKind: "transient",
    });

    // 2. Agent failed (non-transient) -> persistent
    const r2 = makeRecorder();
    await triageTick(
      {
        repoPath: "/repo",
        source: makeSource(items, r2),
        backend: fakeBackend(),
        agent: { run: async () => ({ status: "failed", error: "cannot decompose" }) },
        lock: { acquire: async () => true, release: async () => {} },
        events: { emit: async (e) => void r2.events.push(e) },
      },
      makeConfig(),
    );
    expect(r2.events.find((e) => e.type === "outcome")).toMatchObject({
      type: "outcome",
      state: "failed",
      failureKind: "persistent",
    });

    // 3. Missing triage plan -> persistent
    const r3 = makeRecorder();
    await triageTick(
      {
        repoPath: "/repo",
        source: makeSource(items, r3),
        backend: fakeBackend({
          exec: async () => ({ ...ok, exitCode: 1, stdout: "" }),
        }),
        agent: { run: async () => ({ status: "done", summary: "ok" }) },
        lock: { acquire: async () => true, release: async () => {} },
        events: { emit: async (e) => void r3.events.push(e) },
      },
      makeConfig(),
    );
    expect(r3.events.find((e) => e.type === "outcome")).toMatchObject({
      type: "outcome",
      state: "failed",
      failureKind: "persistent",
    });
  });

  it("handles giveUp errors safely without crashing the tick", async () => {
    const items = [
      { id: "TJ-1", title: "exhausted" },
      { id: "TJ-2", title: "healthy" },
    ];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 30_000, "persistent", TRIAGE_RUN_KIND),
      failedRow("TJ-1", now - 10_000, "persistent", TRIAGE_RUN_KIND),
    ];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder, {
        comment: async (item, body) => {
          if (item.id === "TJ-1") throw new Error("linear 503");
          recorder.commented.push({ id: item.id, body });
        },
      }),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
      history: { listRuns: async () => rows },
    };

    const out = await triageTick(deps, makeConfig({ maxFailures: 2 }));
    expect(out.lockAcquired).toBe(true);
    expect(out.results[0]).toMatchObject({ itemId: "TJ-1", state: "failed", error: "linear 503" });
    expect(out.results[1]).toEqual({ itemId: "TJ-2", state: "noop" });
    expect(recorder.reset).toEqual(["TJ-1"]);
    expect(recorder.agentRuns).toEqual(["TJ-2"]);
  });

  it("does not call reset or emit orphan events when claim() throws during giveUp", async () => {
    const items = [
      { id: "TJ-1", title: "exhausted" },
      { id: "TJ-2", title: "healthy" },
    ];
    const recorder = makeRecorder();
    const now = Date.now();
    const rows = [
      failedRow("TJ-1", now - 30_000, "persistent", TRIAGE_RUN_KIND),
      failedRow("TJ-1", now - 10_000, "persistent", TRIAGE_RUN_KIND),
    ];
    const deps: TriageDeps = {
      repoPath: "/repo",
      source: makeSource(items, recorder, {
        claim: async (item) => {
          if (item.id === "TJ-1") throw new Error("claim 500");
          recorder.claimed.push(item.id);
          return true;
        },
      }),
      backend: fakeBackend(),
      agent: {
        run: async ({ item }) => {
          recorder.agentRuns.push(item.id);
          return { status: "blocked", questions: "Need details." };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void recorder.events.push(e) },
      history: { listRuns: async () => rows },
    };

    const out = await triageTick(deps, makeConfig({ maxFailures: 2 }));
    expect(out.lockAcquired).toBe(true);
    expect(out.results[0]).toMatchObject({ itemId: "TJ-1", state: "failed", error: "claim 500" });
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

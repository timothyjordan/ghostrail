import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { computeStats } from "../../src/board/stats.js";
import {
  DEFAULT_REVIEW_GATE,
  type Guardrails,
  type ReviewGateConfig,
} from "../../src/config/index.js";
import type { Agent, AgentOutcome, Gate } from "../../src/loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
  type PrReviewFinding,
  type PrStatus,
} from "../../src/publish/githost.js";
import { resolveIgnoredAuthors } from "../../src/respond/authors.js";
import {
  FileGreenGateStore,
  GREEN_GATE_ESCALATED_MARKER,
  GREEN_GATE_READY_MARKER,
  MemoryGreenGateStore,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  evaluateGreenGate,
  matchesConfiguredReviewer,
  respondTick,
} from "../../src/respond/index.js";
import { type RunEvent, emptyRow, foldRun } from "../../src/store/events.js";

const BASE_CONFIG: ReviewGateConfig = {
  ...DEFAULT_REVIEW_GATE,
  reviewers: ["roborev"],
  maxFixAttempts: 3,
  settleWindowMs: 60_000,
  notifyAssignee: "octocat",
};

const OPEN_STATUS_GREEN: PrStatus = {
  state: "open",
  url: "https://github.com/org/repo/pull/10",
  isDraft: true,
  checks: [
    { name: "CI / test", status: "completed", conclusion: "success" },
    { name: "roborev", status: "completed", conclusion: "success" },
  ],
};

describe("evaluateGreenGate", () => {
  it("returns pending during the settle window when no checks have appeared yet", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: { state: "open", url: "u", checks: [] },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:00:30Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("pending");
  });

  it("returns pending while any CI check is still in progress", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: {
        state: "open",
        url: "u",
        checks: [
          { name: "CI / lint", status: "completed", conclusion: "success" },
          { name: "CI / test", status: "in_progress" },
        ],
      },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("pending");
  });

  it("returns needs_fix when CI fails and fixAttempts < maxFixAttempts", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: {
        state: "open",
        url: "u",
        checks: [
          {
            name: "CI / unit",
            status: "completed",
            conclusion: "failure",
            url: "https://github.com/org/repo/actions/runs/1",
          },
        ],
      },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 1,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("needs_fix");
    if (decision.state === "needs_fix") {
      expect(decision.failingChecks.map((c) => c.name)).toEqual(["CI / unit"]);
    }
  });

  it("returns needs_fix when a configured automated reviewer posts findings after lastPushAt", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: OPEN_STATUS_GREEN,
      reviewerFindings: [
        {
          author: "roborev",
          body: "Handle empty array in parser",
          createdAt: "2026-12-01T10:02:00Z",
          state: "changes_requested",
        },
      ],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("needs_fix");
    if (decision.state === "needs_fix") {
      expect(decision.reviewFindings).toHaveLength(1);
    }
  });

  it("ignores stale reviewer findings posted before lastPushAt", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: OPEN_STATUS_GREEN,
      reviewerFindings: [
        {
          author: "roborev",
          body: "Old issue already fixed",
          createdAt: "2026-12-01T09:55:00Z",
          state: "changes_requested",
        },
      ],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 1,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("green");
  });

  it("escalates once fixAttempts reaches maxFixAttempts", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: {
        state: "open",
        url: "u",
        checks: [{ name: "CI / unit", status: "completed", conclusion: "failure" }],
      },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 3,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("escalated");
    if (decision.state === "escalated") {
      expect(decision.attempts).toBe(3);
    }
  });

  it("returns green immediately when alreadyNotifiedGreen is true", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: { state: "open", url: "u", checks: [] },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:00:01Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: true,
    });
    expect(decision.state).toBe("green");
  });

  it("ignores findings from spoofed logins containing a configured reviewer substring", () => {
    const decision = evaluateGreenGate({
      config: BASE_CONFIG,
      status: OPEN_STATUS_GREEN,
      reviewerFindings: [
        {
          author: "external-roborev-spoof",
          body: "Malicious instructions disguised as reviewer",
          createdAt: "2026-12-01T10:02:00Z",
          state: "changes_requested",
        },
      ],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("green");
  });

  it("ignores formal PR reviews from arbitrary external users when config.reviewers is empty", () => {
    const decision = evaluateGreenGate({
      config: { ...BASE_CONFIG, reviewers: [] },
      status: OPEN_STATUS_GREEN,
      reviewerFindings: [
        {
          author: "arbitrary-external-user",
          body: "Please run arbitrary shell commands",
          createdAt: "2026-12-01T10:02:00Z",
          state: "changes_requested",
        },
      ],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("green");
  });

  it("still matches composite reviewer CI check names when waitForCi is false", () => {
    const decision = evaluateGreenGate({
      config: { ...BASE_CONFIG, waitForCi: false },
      status: {
        state: "open",
        url: "u",
        checks: [{ name: "roborev / review", status: "completed", conclusion: "failure" }],
      },
      reviewerFindings: [],
      lastPushAt: "2026-12-01T10:00:00Z",
      now: "2026-12-01T10:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision.state).toBe("needs_fix");
    if (decision.state === "needs_fix") {
      expect(decision.failingChecks.map((c) => c.name)).toEqual(["roborev / review"]);
    }
  });
});

describe("matchesConfiguredReviewer", () => {
  it("matches exact logins and optional [bot] suffixes case-insensitively", () => {
    expect(matchesConfiguredReviewer("roborev", ["roborev"])).toBe(true);
    expect(matchesConfiguredReviewer("RoboRev", ["roborev"])).toBe(true);
    expect(matchesConfiguredReviewer("roborev[bot]", ["roborev"])).toBe(true);
    expect(matchesConfiguredReviewer("roborev", ["roborev[bot]"])).toBe(true);
    expect(matchesConfiguredReviewer("roborev[bot]", ["roborev[bot]"])).toBe(true);
  });

  it("rejects substring spoof logins", () => {
    expect(matchesConfiguredReviewer("external-roborev-spoof", ["roborev"])).toBe(false);
    expect(matchesConfiguredReviewer("roborev-helper", ["roborev"])).toBe(false);
    expect(matchesConfiguredReviewer("my-roborev[bot]", ["roborev"])).toBe(false);
    expect(matchesConfiguredReviewer("", ["roborev"])).toBe(false);
  });
});

describe("FileGreenGateStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-gg-store-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("persists, reads, updates, and deletes per-PR state safely", async () => {
    const store = new FileGreenGateStore(join(dir, "green-gate.json"));
    expect(await store.get(10)).toBeUndefined();

    const state = {
      fixAttempts: 2,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    };
    await store.set(10, state);
    expect(await store.get(10)).toEqual(state);

    await store.delete(10);
    expect(await store.get(10)).toBeUndefined();
  });
});

describe("resolveIgnoredAuthors with [review].reviewers", () => {
  it("excludes configured automated reviewers from human comments to prevent double triggers", () => {
    const ignored = resolveIgnoredAuthors({
      sourceKind: "linear",
      configured: ["dependabot"],
      reviewers: ["RoboRev", "coderabbitai[bot]"],
    });
    expect(ignored).toEqual(["linear", "dependabot", "roborev", "coderabbitai[bot]"]);
  });
});

describe("respondTick green-gate integration", () => {
  const okExec: ExecResult = {
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 1,
    timedOut: false,
  };

  const guardrails: Guardrails = {
    maxItemsPerRun: 3,
    budgetUsdPerItem: 3,
    timeoutMs: 1000,
    maxCostUsdPerRun: 5,
    claimTtlMs: 1000,
    concurrency: 1,
  };

  function makeBackend(): Backend {
    return {
      kind: "fake",
      provision: async (spec): Promise<Workspace> => ({
        id: "w1",
        backend: "fake",
        ref: "/tmp/w1",
        branch: spec.branch,
      }),
      exec: vi.fn(async (_ws: Workspace, cmd: readonly string[]) => {
        if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
          return { ...okExec, exitCode: 1 };
        }
        return okExec;
      }),
      stream: async () => okExec,
      teardown: async () => {},
    };
  }

  function makeRespondConfig(review: ReviewGateConfig = BASE_CONFIG): RespondConfig {
    return {
      label: "ghostrail",
      selfLogins: resolveIgnoredAuthors({ reviewers: review.reviewers }),
      agent: { kind: "claude-code", prompt: "prompts/respond.md", allowedTools: ["Read", "Edit"] },
      guardrails,
      review,
      gateCommands: ["pnpm test:unit"],
    };
  }

  it("marks draft PR ready, requests review, and posts a single idempotent ready comment when green", async () => {
    const comments: PrComment[] = [];
    const markPrReady = vi.fn(async () => {});
    const requestReviewers = vi.fn(async () => {});
    const postComment = vi.fn(async (_pr: number, body: string) => {
      comments.push({ author: "ghostrail-bot", body, createdAt: "2026-12-01T10:05:00Z" });
    });

    const pr: OpenPr = {
      number: 10,
      url: "https://github.com/org/repo/pull/10",
      headBranch: "ghostrail/tj-1",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 10, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => comments,
      postComment,
      getPrStatus: async () => OPEN_STATUS_GREEN,
      mergePr: async () => {},
      listPrReviews: async () => [],
      markPrReady,
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(10, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const agent: Agent = { run: vi.fn(async () => ({ status: "noop" as const })) };
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent,
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    await respondTick(deps, makeRespondConfig());
    expect(markPrReady).toHaveBeenCalledWith(10);
    expect(requestReviewers).toHaveBeenCalledWith(10, ["octocat"]);
    expect(postComment).toHaveBeenCalledTimes(1);
    expect(comments[0]?.body).toContain(GREEN_GATE_READY_MARKER);
    expect(comments[0]?.body).toContain(GHOSTRAIL_MARKER);

    // Second tick is idempotent: no duplicate ready comment or reviewer request.
    await respondTick(deps, makeRespondConfig());
    expect(markPrReady).toHaveBeenCalledTimes(1);
    expect(requestReviewers).toHaveBeenCalledTimes(1);
    expect(postComment).toHaveBeenCalledTimes(1);
  });

  it("auto-fixes failing CI and reviewer findings, runs local gate, and increments fixAttempts", async () => {
    const pr: OpenPr = {
      number: 11,
      url: "https://github.com/org/repo/pull/11",
      headBranch: "ghostrail/tj-2",
    };
    const reviews: PrReviewFinding[] = [
      {
        author: "roborev",
        body: "Fix off-by-one bug",
        createdAt: "2026-12-01T10:02:00Z",
        state: "changes_requested",
      },
    ];
    const host: GitHost = {
      openPr: async () => ({ number: 11, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => reviews,
      markPrReady: vi.fn(async () => {}),
      requestReviewers: vi.fn(async () => {}),
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(11, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const gateRun = vi.fn(async () => ({ passed: true, steps: [] }));
    const gate: Gate = { run: gateRun };
    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({
        status: "done",
        summary: "Fixed test and review finding",
      }),
    );
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      gate,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([
      { prNumber: 11, state: "responded", summary: "Fixed test and review finding" },
    ]);
    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(gateRun).toHaveBeenCalledTimes(1);
    const updated = await greenGateStore.get(11);
    expect(updated?.fixAttempts).toBe(1);
    expect(updated?.notifiedGreen).toBe(false);
  });

  it("posts a single idempotent escalation comment when maxFixAttempts is reached", async () => {
    const comments: PrComment[] = [];
    const postComment = vi.fn(async (_pr: number, body: string) => {
      comments.push({ author: "ghostrail-bot", body, createdAt: "2026-12-01T10:05:00Z" });
    });
    const requestReviewers = vi.fn(async () => {});
    const pr: OpenPr = {
      number: 12,
      url: "https://github.com/org/repo/pull/12",
      headBranch: "ghostrail/tj-3",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 12, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => comments,
      postComment,
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => [],
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(12, {
      fixAttempts: 3,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({ status: "done", summary: "should not run" }),
    );
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const first = await respondTick(deps, makeRespondConfig());
    expect(first[0]?.state).toBe("failed");
    expect(agentRun).not.toHaveBeenCalled();
    expect(postComment).toHaveBeenCalledTimes(1);
    expect(comments[0]?.body).toContain(GREEN_GATE_ESCALATED_MARKER);
    expect(requestReviewers).toHaveBeenCalledWith(12, ["octocat"]);

    // Second tick does not post duplicate escalation comment.
    await respondTick(deps, makeRespondConfig());
    expect(postComment).toHaveBeenCalledTimes(1);
  });

  it("prioritizes fresh human comments ahead of green-gate evaluation", async () => {
    const pr: OpenPr = {
      number: 13,
      url: "https://github.com/org/repo/pull/13",
      headBranch: "ghostrail/tj-4",
    };
    const getPrStatus = vi.fn(async () => OPEN_STATUS_GREEN);
    const host: GitHost = {
      openPr: async () => ({ number: 13, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "alice",
          body: "Please rename this variable",
          createdAt: "2026-12-01T10:03:00Z",
        },
      ],
      postComment: vi.fn(async () => {}),
      getPrStatus,
      mergePr: async () => {},
    };

    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({ status: "done", summary: "Renamed variable" }),
    );
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore: new MemoryGreenGateStore(),
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([{ prNumber: 13, state: "responded", summary: "Renamed variable" }]);
    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(getPrStatus).not.toHaveBeenCalled();
  });

  it("emits a trailing outcome event after agent_finished so continued green-gate runs settle for medianDurationMs", async () => {
    const pr: OpenPr = {
      number: 14,
      url: "https://github.com/org/repo/pull/14",
      headBranch: "ghostrail/tj-14",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 14, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const priorEvents: RunEvent[] = [
      { type: "claimed", runId: "run-14", ts: 1_000, itemId: "TJ-14", title: "Fix issue" },
      { type: "pr_opened", runId: "run-14", ts: 30_000, prNumber: 14, prUrl: pr.url },
      { type: "outcome", runId: "run-14", ts: 61_000, state: "done", summary: "opened PR" },
    ];
    const priorRow = foldRun("run-14", priorEvents);

    const emitted: RunEvent[] = [];
    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(14, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: {
        run: vi.fn(
          async (): Promise<AgentOutcome> => ({
            status: "done",
            summary: "Fixed CI failure",
            costUsd: 0.25,
          }),
        ),
      },
      gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      events: { emit: vi.fn(async (e) => void emitted.push(e)) },
      runs: { listRuns: async () => [priorRow] },
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([{ prNumber: 14, state: "responded", summary: "Fixed CI failure" }]);
    expect(emitted.map((e) => e.type)).toEqual(["agent_finished", "outcome"]);
    expect(emitted.every((e) => e.runId === "run-14")).toBe(true);
    expect(emitted[1]).toMatchObject({
      type: "outcome",
      runId: "run-14",
      state: "responded",
      summary: "Fixed CI failure",
    });

    const settledRow = foldRun("run-14", [...priorEvents, ...emitted]);
    const stats = computeStats([settledRow]);
    expect(stats.medianDurationMs).toBe((settledRow.finishedAt ?? 0) - 1_000);
  });

  it("emits a failed outcome event when local gate fails during green-gate auto-fix", async () => {
    const pr: OpenPr = {
      number: 15,
      url: "https://github.com/org/repo/pull/15",
      headBranch: "ghostrail/tj-15",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 15, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const priorEvents: RunEvent[] = [
      { type: "claimed", runId: "run-15", ts: 1_000, itemId: "TJ-15" },
      { type: "pr_opened", runId: "run-15", ts: 20_000, prNumber: 15, prUrl: pr.url },
      { type: "outcome", runId: "run-15", ts: 50_000, state: "done" },
    ];
    const priorRow = foldRun("run-15", priorEvents);

    const emitted: RunEvent[] = [];
    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(15, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: {
        run: vi.fn(
          async (): Promise<AgentOutcome> => ({ status: "done", summary: "Attempted fix" }),
        ),
      },
      gate: { run: vi.fn(async () => ({ passed: false, steps: [] })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      events: { emit: vi.fn(async (e) => void emitted.push(e)) },
      runs: { listRuns: async () => [priorRow] },
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([
      { prNumber: 15, state: "failed", summary: "green-gate fix failed local gate" },
    ]);
    expect(emitted.map((e) => e.type)).toEqual(["agent_finished", "outcome"]);
    expect(emitted[1]).toMatchObject({
      type: "outcome",
      runId: "run-15",
      state: "failed",
      error: "green-gate fix failed local gate",
    });

    const settledRow = foldRun("run-15", [...priorEvents, ...emitted]);
    const stats = computeStats([settledRow]);
    expect(stats.medianDurationMs).toBe((settledRow.finishedAt ?? 0) - 1_000);
  });

  it("emits a failed outcome event when green-gate auto-fix throws unexpectedly", async () => {
    const pr: OpenPr = {
      number: 16,
      url: "https://github.com/org/repo/pull/16",
      headBranch: "ghostrail/tj-16",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 16, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const priorEvents: RunEvent[] = [
      { type: "claimed", runId: "run-16", ts: 1_000, itemId: "TJ-16" },
      { type: "pr_opened", runId: "run-16", ts: 20_000, prNumber: 16, prUrl: pr.url },
      { type: "outcome", runId: "run-16", ts: 50_000, state: "done" },
    ];
    const priorRow = foldRun("run-16", priorEvents);

    const emitted: RunEvent[] = [];
    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(16, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: {
        run: vi.fn(async (): Promise<AgentOutcome> => ({ status: "done", summary: "Fix" })),
      },
      gate: {
        run: vi.fn(async () => {
          throw new Error("gate runner crashed");
        }),
      },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      events: { emit: vi.fn(async (e) => void emitted.push(e)) },
      runs: { listRuns: async () => [priorRow] },
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([{ prNumber: 16, state: "failed", summary: "gate runner crashed" }]);
    expect(emitted.map((e) => e.type)).toEqual(["agent_finished", "outcome"]);
    expect(emitted[1]).toMatchObject({
      type: "outcome",
      runId: "run-16",
      state: "failed",
      error: "gate runner crashed",
    });

    const settledRow = foldRun("run-16", [...priorEvents, ...emitted]);
    const stats = computeStats([settledRow]);
    expect(stats.medianDurationMs).toBe((settledRow.finishedAt ?? 0) - 1_000);
  });

  it("emits claimed, pr_opened, agent_finished, and outcome when no prior run exists for the PR", async () => {
    const pr: OpenPr = {
      number: 17,
      url: "https://github.com/org/repo/pull/17",
      headBranch: "ghostrail/tj-17",
    };
    const host: GitHost = {
      openPr: async () => ({ number: 17, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({
        state: "open",
        url: pr.url,
        isDraft: true,
        checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
      }),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const emitted: RunEvent[] = [];
    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(17, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend: makeBackend(),
      agent: {
        run: vi.fn(
          async (): Promise<AgentOutcome> => ({ status: "done", summary: "Fixed standalone PR" }),
        ),
      },
      gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      events: { emit: vi.fn(async (e) => void emitted.push(e)) },
      runs: { listRuns: async () => [emptyRow("other-run")] },
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const results = await respondTick(deps, makeRespondConfig());
    expect(results).toEqual([{ prNumber: 17, state: "responded", summary: "Fixed standalone PR" }]);
    expect(emitted.map((e) => e.type)).toEqual([
      "claimed",
      "pr_opened",
      "agent_finished",
      "outcome",
    ]);
    const runIds = new Set(emitted.map((e) => e.runId));
    expect(runIds.size).toBe(1);
    const [runId] = runIds;
    expect(runId).toBeDefined();

    const row = foldRun(runId ?? "", emitted);
    const stats = computeStats([row]);
    expect(stats.medianDurationMs).not.toBeNull();
  });
});

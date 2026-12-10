import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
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
});

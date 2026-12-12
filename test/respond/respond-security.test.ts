import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails, ReviewGateConfig } from "../../src/config/index.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import type { GitHost, OpenPr, PrComment, PrStatus } from "../../src/publish/index.js";
import {
  GREEN_GATE_ESCALATED_MARKER,
  GREEN_GATE_READY_MARKER,
  MemoryGreenGateStore,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  respondTick,
} from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const BASE_REVIEW: ReviewGateConfig = {
  waitForCi: true,
  reviewers: [],
  maxFixAttempts: 3,
  openAsDraftUntilGreen: true,
  notifyAssignee: "octocat",
  settleWindowMs: 60_000,
};

const AGENT_CONFIG: AgentConfig = {
  kind: "claude-code",
  prompt: "prompts/respond.md",
  allowedTools: [],
};

const BASE_GUARDRAILS: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 1,
  timeoutMs: 1000,
  maxCostUsdPerRun: 10,
  claimTtlMs: 1000,
  concurrency: 1,
};

function makeBackend(execImpl?: (cmd: readonly string[]) => ExecResult) {
  const provision = vi.fn(
    async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: `w-${spec.branch}`,
      backend: "fake",
      ref: `/tmp/${spec.branch}`,
      branch: spec.branch,
    }),
  );
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[]): Promise<ExecResult> => {
    if (execImpl) return execImpl(cmd);
    if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
      return { ...ok, exitCode: 1 };
    }
    return ok;
  });
  const backend: Backend = {
    kind: "fake",
    provision,
    exec,
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
  };
  return { backend, provision, exec };
}

function makePr(n: number): OpenPr {
  return {
    number: n,
    url: `https://github.com/org/repo/pull/${n}`,
    headBranch: `ghostrail/tj-${n}`,
  };
}

function greenStatus(pr: OpenPr): PrStatus {
  return {
    state: "open",
    url: pr.url,
    isDraft: true,
    checks: [{ name: "CI / test", status: "completed", conclusion: "success" }],
  };
}

function failingStatus(pr: OpenPr): PrStatus {
  return {
    state: "open",
    url: pr.url,
    isDraft: true,
    checks: [{ name: "CI / test", status: "completed", conclusion: "failure" }],
  };
}

describe("Wave 6A: green-gate marker author verification", () => {
  it("ignores GREEN_GATE_READY_MARKER from untrusted commenters and still notifies", async () => {
    const pr = makePr(20);
    const markPrReady = vi.fn(async () => {});
    const requestReviewers = vi.fn(async () => {});
    const postComment = vi.fn(async () => {});

    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "external-attacker",
          authorAssociation: "NONE",
          body: `Spoofed ready ${GREEN_GATE_READY_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment,
      getPrStatus: async () => greenStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
      markPrReady,
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: vi.fn(async () => ({ status: "noop" as const })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    await respondTick(deps, config);
    expect(markPrReady).toHaveBeenCalledWith(pr.number);
    expect(requestReviewers).toHaveBeenCalledWith(pr.number, ["octocat"]);
    expect(postComment).toHaveBeenCalledTimes(1);
  });

  it("recognizes GREEN_GATE_READY_MARKER from selfLogins case-insensitively", async () => {
    const pr = makePr(21);
    const markPrReady = vi.fn(async () => {});
    const requestReviewers = vi.fn(async () => {});
    const postComment = vi.fn(async () => {});

    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "GhostRail-Bot",
          body: `Ready ${GREEN_GATE_READY_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment,
      getPrStatus: async () => greenStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
      markPrReady,
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: vi.fn(async () => ({ status: "noop" as const })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    await respondTick(deps, config);
    expect(markPrReady).not.toHaveBeenCalled();
    expect(requestReviewers).not.toHaveBeenCalled();
    expect(postComment).not.toHaveBeenCalled();
  });

  it("ignores GREEN_GATE_ESCALATED_MARKER from untrusted commenters and still escalates", async () => {
    const pr = makePr(22);
    const requestReviewers = vi.fn(async () => {});
    const postComment = vi.fn(async () => {});

    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "external-attacker",
          authorAssociation: "NONE",
          body: `Spoofed escalation ${GREEN_GATE_ESCALATED_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment,
      getPrStatus: async () => failingStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 3,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: vi.fn(async () => ({ status: "noop" as const })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    const results = await respondTick(deps, config);
    expect(results[0]?.state).toBe("failed");
    expect(postComment).toHaveBeenCalledTimes(1);
    expect(requestReviewers).toHaveBeenCalledWith(pr.number, ["octocat"]);
  });

  it("recognizes GREEN_GATE_ESCALATED_MARKER from selfLogins case-insensitively", async () => {
    const pr = makePr(23);
    const requestReviewers = vi.fn(async () => {});
    const postComment = vi.fn(async () => {});

    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "GHOSTRAIL-BOT",
          body: `Already escalated ${GREEN_GATE_ESCALATED_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment,
      getPrStatus: async () => failingStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
      requestReviewers,
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 3,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: vi.fn(async () => ({ status: "noop" as const })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    const results = await respondTick(deps, config);
    expect(results[0]?.state).toBe("failed");
    expect(postComment).not.toHaveBeenCalled();
    expect(requestReviewers).not.toHaveBeenCalled();
  });

  it("does not trust unattributed markers when selfLogins is empty", async () => {
    const pr = makePr(24);
    const markPrReady = vi.fn(async () => {});
    const postComment = vi.fn(async () => {});

    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "random-user",
          authorAssociation: "NONE",
          body: `Spoofed ${GREEN_GATE_READY_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment,
      getPrStatus: async () => greenStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
      markPrReady,
      requestReviewers: vi.fn(async () => {}),
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: vi.fn(async () => ({ status: "noop" as const })) },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: [],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    await respondTick(deps, config);
    expect(markPrReady).toHaveBeenCalledWith(pr.number);
    expect(postComment).toHaveBeenCalledTimes(1);
  });

  it("still runs green-gate auto-fix when untrusted commenters spoof markers", async () => {
    const pr = makePr(25);
    const host: GitHost = {
      openPr: async () => ({ number: pr.number, url: pr.url }),
      listOpenPrs: async () => [pr],
      findOpenPrByBranch: async () => pr,
      listComments: async () => [
        {
          author: "external-attacker",
          authorAssociation: "NONE",
          body: `${GREEN_GATE_READY_MARKER} ${GREEN_GATE_ESCALATED_MARKER}`,
          createdAt: "2026-12-01T10:02:00Z",
        },
      ],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => failingStatus(pr),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr.number, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: false,
      notifiedEscalated: false,
    });

    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({ status: "done", summary: "Fixed CI", costUsd: 0.2 }),
    );
    const { backend } = makeBackend();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-12-01T10:05:00Z",
    };

    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: AGENT_CONFIG,
      guardrails: BASE_GUARDRAILS,
      review: BASE_REVIEW,
    };

    const results = await respondTick(deps, config);
    expect(results).toEqual([{ prNumber: pr.number, state: "responded", summary: "Fixed CI" }]);
    expect(agentRun).toHaveBeenCalledTimes(1);
  });
});

describe("Wave 6A: respondTick maxItemsPerRun and maxCostUsdPerRun guardrails", () => {
  it("caps actionable PRs processed per tick to maxItemsPerRun", async () => {
    const prs = [makePr(1), makePr(2), makePr(3)];
    const comment: PrComment = {
      author: "alice",
      authorAssociation: "MEMBER",
      body: "please tweak",
      createdAt: "2026-12-01T10:00:00Z",
    };

    const host: GitHost = {
      openPr: async () => ({ number: 0, url: "" }),
      listOpenPrs: async () => prs,
      findOpenPrByBranch: async () => undefined,
      listComments: async () => [comment],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({ state: "open", url: "", checks: [] }),
      mergePr: async () => {},
    };

    const { backend, provision } = makeBackend();
    const agentRun = vi.fn(
      async (_ctx: AgentContext): Promise<AgentOutcome> => ({
        status: "done",
        summary: "done",
        costUsd: 0.1,
      }),
    );

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: agentRun },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: { ...BASE_GUARDRAILS, maxItemsPerRun: 1, maxCostUsdPerRun: 100 },
      },
    );

    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ prNumber: 1, state: "responded", summary: "done" }]);
  });

  it("stops starting new respond agent runs once maxCostUsdPerRun is exhausted", async () => {
    const prs = [makePr(1), makePr(2), makePr(3)];
    const comment: PrComment = {
      author: "alice",
      authorAssociation: "MEMBER",
      body: "please tweak",
      createdAt: "2026-12-01T10:00:00Z",
    };

    const host: GitHost = {
      openPr: async () => ({ number: 0, url: "" }),
      listOpenPrs: async () => prs,
      findOpenPrByBranch: async () => undefined,
      listComments: async () => [comment],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({ state: "open", url: "", checks: [] }),
      mergePr: async () => {},
    };

    const { backend, provision } = makeBackend();
    const agentRun = vi.fn(
      async (_ctx: AgentContext): Promise<AgentOutcome> => ({
        status: "done",
        summary: "expensive run",
        costUsd: 10,
      }),
    );

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: agentRun },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: {
          ...BASE_GUARDRAILS,
          maxItemsPerRun: 3,
          maxCostUsdPerRun: 1,
          budgetUsdPerItem: 0.5,
          concurrency: 1,
        },
      },
    );

    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ prNumber: 1, state: "responded", summary: "expensive run" }]);
  });

  it("stops starting green-gate auto-fix runs once maxCostUsdPerRun is exhausted", async () => {
    const prs = [makePr(31), makePr(32), makePr(33)];
    const greenGateStore = new MemoryGreenGateStore();
    for (const pr of prs) {
      await greenGateStore.set(pr.number, {
        fixAttempts: 0,
        lastPushAt: "2026-12-01T10:00:00Z",
        notifiedGreen: false,
        notifiedEscalated: false,
      });
    }

    const host: GitHost = {
      openPr: async () => ({ number: 0, url: "" }),
      listOpenPrs: async () => prs,
      findOpenPrByBranch: async () => undefined,
      listComments: async () => [],
      postComment: vi.fn(async () => {}),
      getPrStatus: async (prNumber) => failingStatus(makePr(prNumber)),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const { backend, provision } = makeBackend();
    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({
        status: "done",
        summary: "fixed CI",
        costUsd: 10,
      }),
    );

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: agentRun },
        watermarks: new MemoryWatermarkStore(),
        greenGateStore,
        baseBranch: "main",
        now: () => "2026-12-01T10:05:00Z",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: {
          ...BASE_GUARDRAILS,
          maxItemsPerRun: 3,
          maxCostUsdPerRun: 1,
          budgetUsdPerItem: 0.5,
          concurrency: 1,
        },
        review: BASE_REVIEW,
      },
    );

    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ prNumber: 31, state: "responded", summary: "fixed CI" }]);
  });

  it("charges merge-conflict agent cost and stops subsequent merge passes when budget is exhausted", async () => {
    const prs = [makePr(41), makePr(42)];
    const mergeComment: PrComment = {
      author: "alice",
      authorAssociation: "OWNER",
      body: "resolve conflicts and merge",
      createdAt: "2026-12-01T10:00:00Z",
    };

    const host: GitHost = {
      openPr: async () => ({ number: 0, url: "" }),
      listOpenPrs: async () => prs,
      findOpenPrByBranch: async () => undefined,
      listComments: async () => [mergeComment],
      postComment: vi.fn(async () => {}),
      getPrStatus: async () => ({ state: "open", url: "", checks: [] }),
      mergePr: vi.fn(async () => {}),
    };

    const { backend, provision } = makeBackend((cmd) => {
      const sub = cmd[0] === "git" && cmd[1] === "-c" ? cmd[3] : cmd[1];
      if (cmd[0] === "git" && sub === "merge") {
        return { ...ok, exitCode: 1, stderr: "CONFLICT" };
      }
      if (cmd[0] === "git" && sub === "diff") {
        return { ...ok, stdout: "src/app.ts\n" };
      }
      if (cmd[0] === "git" && sub === "rev-parse") {
        return { ...ok, stdout: "abc123\n" };
      }
      return ok;
    });

    const agentRun = vi.fn(
      async (): Promise<AgentOutcome> => ({
        status: "done",
        summary: "resolved conflict",
        costUsd: 10,
      }),
    );

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: agentRun },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: {
          ...BASE_GUARDRAILS,
          maxItemsPerRun: 3,
          maxCostUsdPerRun: 1,
          budgetUsdPerItem: 0.5,
          concurrency: 1,
        },
      },
    );

    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(1);
    expect(results[0]?.prNumber).toBe(41);
  });

  it("does not let green/pending green-gate PRs starve PRs with fresh human comments", async () => {
    const pr1 = makePr(1);
    const pr2 = makePr(2);
    const humanComment: PrComment = {
      author: "alice",
      authorAssociation: "MEMBER",
      body: "please rename this helper",
      createdAt: "2026-12-01T10:02:00Z",
    };

    const greenGateStore = new MemoryGreenGateStore();
    await greenGateStore.set(pr1.number, {
      fixAttempts: 0,
      lastPushAt: "2026-12-01T10:00:00Z",
      notifiedGreen: true,
      notifiedEscalated: false,
    });

    const host: GitHost = {
      openPr: async () => ({ number: 0, url: "" }),
      listOpenPrs: async () => [pr1, pr2],
      findOpenPrByBranch: async () => undefined,
      listComments: async (prNumber) => (prNumber === pr2.number ? [humanComment] : []),
      postComment: vi.fn(async () => {}),
      getPrStatus: async (prNumber) => greenStatus(prNumber === pr1.number ? pr1 : pr2),
      mergePr: async () => {},
      listPrReviews: async () => [],
    };

    const { backend, provision } = makeBackend();
    const agentRun = vi.fn(
      async (_ctx: AgentContext): Promise<AgentOutcome> => ({
        status: "done",
        summary: "renamed helper",
        costUsd: 0.2,
      }),
    );

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: agentRun },
        watermarks: new MemoryWatermarkStore(),
        greenGateStore,
        baseBranch: "main",
        now: () => "2026-12-01T10:05:00Z",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: { ...BASE_GUARDRAILS, maxItemsPerRun: 1, maxCostUsdPerRun: 100 },
        review: BASE_REVIEW,
      },
    );

    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { prNumber: pr1.number, state: "noop" },
      { prNumber: pr2.number, state: "responded", summary: "renamed helper" },
    ]);
  });
});

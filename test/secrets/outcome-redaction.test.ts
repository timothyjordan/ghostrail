import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import {
  type AgentConfig,
  DEFAULT_REVIEW_GATE,
  type GhostrailConfig,
  type Guardrails,
} from "../../src/config/index.js";
import { type AgentOutcome, type LoopDeps, runTick } from "../../src/loop/index.js";
import type { PullRequestContent } from "../../src/loop/ports.js";
import type { GitHost, OpenPr, PrComment } from "../../src/publish/index.js";
import { type ReleaseDeps, type ReleaseRunConfig, releaseNow } from "../../src/release/index.js";
import {
  MemoryGreenGateStore,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  respondTick,
} from "../../src/respond/index.js";
import { REDACTION } from "../../src/secrets/redact.js";
import { FileStore } from "../../src/store/file-store.js";

/**
 * Oracle: specs/security-audit-remediation.spec.md, Wave 4 item 2:
 * Complete outcome and error redaction across loop, respond, and release.
 */

const SECRET = "ghp_DUMMYSECRET123456";
const OK: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const AGENT_CONFIG: AgentConfig = {
  kind: "claude-code",
  prompt: "prompt.md",
  allowedTools: [],
};

const GUARDRAILS: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

function makeLoopConfig(openPr = true): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: AGENT_CONFIG,
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: GUARDRAILS,
    output: {
      openPr,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

function makeBackend(): Backend {
  return {
    kind: "fake",
    provision: vi.fn(
      async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w",
        backend: "fake",
        ref: "/w",
        branch: spec.branch,
      }),
    ),
    exec: vi.fn(async (_ws: Workspace, cmd: readonly string[]) => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return { ...OK, exitCode: 1 };
      }
      return OK;
    }),
    stream: vi.fn(async () => OK),
    teardown: vi.fn(async () => {}),
  };
}

let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "ghostrail-redact-"));
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

async function readEventsNdjson(dir: string): Promise<string> {
  return readFile(join(dir, "events.ndjson"), "utf8");
}

describe("runTick outcome and error redaction", () => {
  function buildLoopDeps(
    store: FileStore,
    agentRun: () => Promise<AgentOutcome>,
    options?: {
      comments?: string[];
      openedPrs?: { summary: string; content?: PullRequestContent }[];
      backend?: Backend;
    },
  ): LoopDeps {
    const comments = options?.comments ?? [];
    const openedPrs = options?.openedPrs ?? [];
    return {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-2162", title: "Secret redaction" }],
        claim: async () => true,
        comment: async (_item, body) => {
          comments.push(body);
        },
        listComments: async () => [],
        reassignToHuman: async () => {},
        reset: async () => {},
      },
      backend: options?.backend ?? makeBackend(),
      agent: { run: agentRun },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: {
        openPullRequest: async (_item, _ws, summary, content) => {
          openedPrs.push({ summary, ...(content === undefined ? {} : { content }) });
          return { number: 42, url: "https://github.com/org/repo/pull/42" };
        },
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: store,
      secrets: [SECRET],
    };
  }

  it("redacts summary and testPlan in PR bodies and events.ndjson on done", async () => {
    const store = new FileStore(stateDir);
    const openedPrs: { summary: string; content?: PullRequestContent }[] = [];
    const deps = buildLoopDeps(
      store,
      async () => ({
        status: "done",
        summary: `Fixed auth using ${SECRET}`,
        testPlan: `Verified with token ${SECRET}`,
      }),
      { openedPrs },
    );

    const tick = await runTick(deps, makeLoopConfig(true));
    expect(tick.results[0]?.state).toBe("done");
    expect(tick.results[0]?.summary).not.toContain(SECRET);
    expect(tick.results[0]?.summary).toContain(REDACTION);

    expect(openedPrs).toHaveLength(1);
    expect(openedPrs[0]?.summary).toBe(`Fixed auth using ${REDACTION}`);
    expect(openedPrs[0]?.content?.testPlan).toBe(`Verified with token ${REDACTION}`);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts questions in tracker comments and events.ndjson on blocked", async () => {
    const store = new FileStore(stateDir);
    const comments: string[] = [];
    const deps = buildLoopDeps(
      store,
      async () => ({
        status: "blocked",
        questions: `Should we rotate ${SECRET}?`,
      }),
      { comments },
    );

    await runTick(deps, makeLoopConfig());
    expect(comments).toEqual([`Should we rotate ${REDACTION}?`]);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts error in tracker comments and events.ndjson on failed", async () => {
    const store = new FileStore(stateDir);
    const comments: string[] = [];
    const deps = buildLoopDeps(
      store,
      async () => ({
        status: "failed",
        error: `API rejected ${SECRET}`,
      }),
      { comments },
    );

    await runTick(deps, makeLoopConfig());
    expect(comments).toEqual([`API rejected ${REDACTION}`]);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts reason in tracker comments and events.ndjson on noop", async () => {
    const store = new FileStore(stateDir);
    const comments: string[] = [];
    const deps = buildLoopDeps(
      store,
      async () => ({
        status: "noop",
        reason: `Already configured with ${SECRET}`,
      }),
      { comments },
    );

    await runTick(deps, makeLoopConfig());
    expect(comments).toHaveLength(1);
    expect(comments[0]).not.toContain(SECRET);
    expect(comments[0]).toContain(`Already configured with ${REDACTION}`);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts caught exception messages in events.ndjson and result", async () => {
    const store = new FileStore(stateDir);
    const backend = makeBackend();
    backend.provision = vi.fn(async () => {
      throw new Error(`clone failed for https://${SECRET}@github.com/org/repo`);
    });
    const deps = buildLoopDeps(store, async () => ({ status: "noop" }), { backend });

    const tick = await runTick(deps, makeLoopConfig());
    expect(tick.results[0]?.state).toBe("failed");
    expect(tick.results[0]?.error).not.toContain(SECRET);
    expect(tick.results[0]?.error).toContain(REDACTION);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });
});

describe("respondTick outcome and error redaction", () => {
  const PR: OpenPr = { number: 7, url: "https://github.com/org/repo/pull/7", headBranch: "fix/x" };
  const HUMAN_COMMENT: PrComment = {
    author: "alice",
    body: "please fix",
    createdAt: "2026-02-01T00:00:00Z",
    authorAssociation: "OWNER",
  };
  const RESPOND_CONFIG: RespondConfig = {
    label: "ghostrail",
    selfLogins: ["ghostrail-bot"],
    agent: AGENT_CONFIG,
    guardrails: GUARDRAILS,
  };

  function makeHost(comments: PrComment[], prs: OpenPr[]) {
    const posted: string[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => prs),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => comments),
      postComment: vi.fn(async (_prNumber: number, body: string) => {
        posted.push(body);
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    return { host, posted };
  }

  function buildRespondDeps(
    store: FileStore,
    host: GitHost,
    agentRun: () => Promise<AgentOutcome>,
    backend = makeBackend(),
  ): RespondDeps {
    return {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      baseBranch: "main",
      events: store,
      secrets: [SECRET],
    };
  }

  it.each<{
    name: string;
    outcome: AgentOutcome;
    expectEventRedaction: boolean;
  }>([
    {
      name: "done summary",
      outcome: { status: "done", summary: `Updated config with ${SECRET}` },
      expectEventRedaction: true,
    },
    {
      name: "blocked questions",
      outcome: { status: "blocked", questions: `Need clarification on ${SECRET}` },
      expectEventRedaction: true,
    },
    {
      name: "failed error",
      outcome: { status: "failed", error: `Push failed with ${SECRET}` },
      expectEventRedaction: true,
    },
    {
      name: "noop reason",
      outcome: { status: "noop", reason: `Nothing changed for ${SECRET}` },
      expectEventRedaction: false,
    },
  ])(
    "redacts $name in PR comments and events.ndjson",
    async ({ outcome, expectEventRedaction }) => {
      const store = new FileStore(stateDir);
      const { host, posted } = makeHost([HUMAN_COMMENT], [PR]);
      const deps = buildRespondDeps(store, host, async () => outcome);

      const results = await respondTick(deps, RESPOND_CONFIG);
      expect(posted).toHaveLength(1);
      expect(posted[0]).not.toContain(SECRET);
      expect(posted[0]).toContain(REDACTION);

      if (results[0]?.summary !== undefined) {
        expect(results[0].summary).not.toContain(SECRET);
        expect(results[0].summary).toContain(REDACTION);
      }

      const eventsRaw = await readEventsNdjson(stateDir);
      expect(eventsRaw).not.toContain(SECRET);
      if (expectEventRedaction) {
        expect(eventsRaw).toContain(REDACTION);
      }
    },
  );

  it("redacts caught exception messages in events.ndjson and result", async () => {
    const store = new FileStore(stateDir);
    const { host } = makeHost([HUMAN_COMMENT], [PR]);
    const deps = buildRespondDeps(store, host, async () => {
      throw new Error(`agent crashed with ${SECRET}`);
    });

    const results = await respondTick(deps, RESPOND_CONFIG);
    expect(results[0]?.state).toBe("failed");
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts summary and thrown errors in green-gate auto-fix path", async () => {
    const store = new FileStore(stateDir);
    const { host } = makeHost([], [PR]);
    host.getPrStatus = vi.fn(async () => ({
      state: "open" as const,
      url: PR.url,
      checks: [{ name: "ci", status: "completed", conclusion: "failure" }],
    }));

    const greenGateConfig: RespondConfig = {
      ...RESPOND_CONFIG,
      review: {
        ...DEFAULT_REVIEW_GATE,
        openAsDraftUntilGreen: false,
        settleWindowMs: 0,
        maxFixAttempts: 3,
        reviewers: [],
      },
    };

    const doneDeps: RespondDeps = {
      ...buildRespondDeps(store, host, async () => ({
        status: "done",
        summary: `Fixed CI using ${SECRET}`,
      })),
      greenGateStore: new MemoryGreenGateStore(),
    };
    const doneResults = await respondTick(doneDeps, greenGateConfig);
    expect(doneResults[0]?.state).toBe("responded");
    expect(doneResults[0]?.summary).toBe(`Fixed CI using ${REDACTION}`);

    const errDeps: RespondDeps = {
      ...buildRespondDeps(store, host, async () => {
        throw new Error(`green-gate error ${SECRET}`);
      }),
      greenGateStore: new MemoryGreenGateStore(),
    };
    const errResults = await respondTick(errDeps, greenGateConfig);
    expect(errResults[0]?.state).toBe("failed");
    expect(errResults[0]?.summary).not.toContain(SECRET);
    expect(errResults[0]?.summary).toContain(REDACTION);
  });
});

describe("releaseNow outcome and error redaction", () => {
  const RELEASE_CONFIG: ReleaseRunConfig = {
    agent: AGENT_CONFIG,
    guardrails: GUARDRAILS,
  };

  function buildReleaseDeps(
    store: FileStore,
    agentRun: () => Promise<AgentOutcome>,
    backend = makeBackend(),
  ): ReleaseDeps {
    return {
      repoPath: "/repo",
      backend,
      agent: { run: agentRun },
      baseBranch: "main",
      events: store,
      secrets: [SECRET],
      stateDir,
    };
  }

  it.each<{ name: string; outcome: AgentOutcome }>([
    { name: "done summary", outcome: { status: "done", summary: `Released with ${SECRET}` } },
    {
      name: "blocked questions",
      outcome: { status: "blocked", questions: `Need token ${SECRET}` },
    },
    { name: "failed error", outcome: { status: "failed", error: `npm auth failed ${SECRET}` } },
    { name: "noop reason", outcome: { status: "noop", reason: `Skipped release ${SECRET}` } },
  ])("redacts $name in release events.ndjson and result", async ({ outcome }) => {
    const store = new FileStore(stateDir);
    const deps = buildReleaseDeps(store, async () => outcome);

    const result = await releaseNow(deps, RELEASE_CONFIG);
    expect(result.summary).not.toContain(SECRET);
    expect(result.summary).toContain(REDACTION);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });

  it("redacts caught exception messages in release events.ndjson and result", async () => {
    const store = new FileStore(stateDir);
    const backend = makeBackend();
    backend.provision = vi.fn(async () => {
      throw new Error(`release provision failed with ${SECRET}`);
    });
    const deps = buildReleaseDeps(store, async () => ({ status: "noop" }), backend);

    const result = await releaseNow(deps, RELEASE_CONFIG);
    expect(result.state).toBe("failed");
    expect(result.summary).not.toContain(SECRET);
    expect(result.summary).toContain(REDACTION);

    const eventsRaw = await readEventsNdjson(stateDir);
    expect(eventsRaw).not.toContain(SECRET);
    expect(eventsRaw).toContain(REDACTION);
  });
});

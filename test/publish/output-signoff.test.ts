import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import { type AgentConfig, DEFAULT_REVIEW_GATE, type Guardrails } from "../../src/config/index.js";
import type { AgentOutcome } from "../../src/loop/index.js";
import {
  type GitHost,
  GitHubPublisher,
  type OpenPr,
  type PrComment,
  type PrStatus,
} from "../../src/publish/index.js";
import {
  MERGE_COMMAND_PHRASE,
  MemoryGreenGateStore,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  commitAndPush,
  respondTick,
} from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const fail = (stderr = "", stdout = ""): ExecResult => ({
  exitCode: 1,
  stdout,
  stderr,
  durationMs: 1,
  timedOut: false,
});

const WS: Workspace = {
  id: "w-signoff",
  backend: "fake",
  ref: "/tmp/w-signoff",
  branch: "ghostrail/tj-2311",
};

const AGENT_CONFIG: AgentConfig = {
  kind: "claude-code",
  prompt: "respond.md",
  allowedTools: [],
};

const GUARDRAILS: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 2,
};

function makeFakeHost(overrides: Partial<GitHost> = {}): GitHost {
  return {
    openPr: vi.fn(async () => ({ number: 42, url: "https://github.com/o/r/pull/42" })),
    listOpenPrs: vi.fn(async () => []),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => []),
    postComment: vi.fn(async () => {}),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
    mergePr: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeRecordingBackend(execImpl?: (cmd: readonly string[]) => ExecResult) {
  const calls: string[][] = [];
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(async (spec: ProvisionSpec) => ({
      id: "w-1",
      backend: "fake",
      ref: "/tmp/w-1",
      branch: spec.branch,
    })),
    exec: vi.fn(async (_ws: Workspace, cmd: readonly string[]) => {
      calls.push([...cmd]);
      if (execImpl !== undefined) return execImpl(cmd);
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return fail();
      }
      return ok;
    }),
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
  };
  return { backend, calls };
}

describe("GitHubPublisher signoff option", () => {
  it("passes -s to git commit when signoff is true", async () => {
    const { backend, calls } = makeRecordingBackend(() => ok);
    const publisher = new GitHubPublisher(backend, makeFakeHost(), {
      baseBranch: "main",
      commitType: "feat",
      signoff: true,
    });

    await publisher.openPullRequest({ id: "TJ-2311", title: "Add signoff" }, WS, "Summary");

    const commitCmd = calls.find((cmd) => cmd.includes("commit"));
    expect(commitCmd).toBeDefined();
    expect(commitCmd).toContain("-s");
    expect(commitCmd).toContain("Ghostrail-Pass: run\nGhostrail-Item: TJ-2311");
  });

  it("omits -s and --signoff when signoff is false or omitted", async () => {
    for (const opts of [{ baseBranch: "main" }, { baseBranch: "main", signoff: false }]) {
      const { backend, calls } = makeRecordingBackend(() => ok);
      const publisher = new GitHubPublisher(backend, makeFakeHost(), opts);

      await publisher.openPullRequest({ id: "TJ-2311", title: "No signoff" }, WS, "Summary");

      const commitCmd = calls.find((cmd) => cmd.includes("commit"));
      expect(commitCmd).toBeDefined();
      expect(commitCmd).not.toContain("-s");
      expect(commitCmd).not.toContain("--signoff");
    }
  });

  it("produces a Signed-off-by trailer alongside Ghostrail trailers in a real git repo", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "ghostrail-signoff-"));
    try {
      const git = async (args: string[]) => {
        const res = await spawnCollect(["git", "-C", repoDir, ...args]);
        expect(res.exitCode, res.stderr || res.stdout).toBe(0);
        return res;
      };
      await git(["init", "-q", "-b", "main"]);
      await git(["config", "user.name", "Ghostrail Bot"]);
      await git(["config", "user.email", "ghostrail@example.com"]);
      await writeFile(join(repoDir, "README.md"), "hello\n");
      await git(["add", "README.md"]);
      await git(["commit", "-q", "-m", "initial"]);
      await writeFile(join(repoDir, "change.txt"), "signed\n");

      const realBackend: Backend = {
        kind: "fake",
        provision: vi.fn(),
        exec: vi.fn(async (_ws, cmd) => {
          if (cmd[0] === "git" && cmd.includes("push")) return ok;
          if (cmd[0] === "git") {
            return spawnCollect(["git", "-C", repoDir, ...cmd.slice(1)]);
          }
          return ok;
        }),
        stream: vi.fn(async () => ok),
        teardown: vi.fn(async () => {}),
      };

      const publisher = new GitHubPublisher(realBackend, makeFakeHost(), {
        baseBranch: "main",
        commitType: "feat",
        signoff: true,
      });
      await publisher.openPullRequest({ id: "TJ-2311", title: "DCO commit" }, WS, "Summary");

      const log = await git(["log", "-1", "--format=%B"]);
      expect(log.stdout).toContain("feat: DCO commit (TJ-2311)");
      expect(log.stdout).toContain(
        "Ghostrail-Pass: run\nGhostrail-Item: TJ-2311\nSigned-off-by: Ghostrail Bot <ghostrail@example.com>",
      );
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe("commitAndPush signoff option", () => {
  it("passes -s to git commit when options.signoff is true", async () => {
    const { backend, calls } = makeRecordingBackend();
    const committed = await commitAndPush(
      backend,
      WS,
      "respond: address feedback",
      [],
      undefined,
      ["Ghostrail-Pass: respond"],
      { signoff: true },
    );

    expect(committed).toBe(true);
    const commitCmd = calls.find((cmd) => cmd.includes("commit"));
    expect(commitCmd).toBeDefined();
    expect(commitCmd).toContain("-s");
  });

  it("omits -s and --signoff when options.signoff is false or omitted", async () => {
    for (const opts of [undefined, { signoff: false }]) {
      const { backend, calls } = makeRecordingBackend();
      const committed = await commitAndPush(
        backend,
        WS,
        "respond: address feedback",
        [],
        undefined,
        ["Ghostrail-Pass: respond"],
        opts,
      );

      expect(committed).toBe(true);
      const commitCmd = calls.find((cmd) => cmd.includes("commit"));
      expect(commitCmd).toBeDefined();
      expect(commitCmd).not.toContain("-s");
      expect(commitCmd).not.toContain("--signoff");
    }
  });
});

describe("respondTick signoff forwarding", () => {
  const pr: OpenPr = {
    number: 27,
    url: "https://github.com/o/r/pull/27",
    headBranch: "ghostrail/tj-2311",
  };
  const doneAgent = {
    run: vi.fn(async (): Promise<AgentOutcome> => ({ status: "done", summary: "Fixed." })),
  };

  it("passes -s on human-feedback commits when signoff is true and omits it when false", async () => {
    const comment: PrComment = {
      id: "c1",
      author: "timothyjordan",
      body: "Please update copy.",
      createdAt: "2026-12-20T01:00:00Z",
      authorAssociation: "OWNER",
    };

    for (const signoff of [true, false] as const) {
      const { backend, calls } = makeRecordingBackend();
      const deps: RespondDeps = {
        repoPath: "/repo",
        host: makeFakeHost({
          listOpenPrs: vi.fn(async () => [pr]),
          listComments: vi.fn(async () => [comment]),
        }),
        backend,
        agent: doneAgent,
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      };
      const cfg: RespondConfig = {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: GUARDRAILS,
        signoff,
      };

      const results = await respondTick(deps, cfg);
      expect(results[0]?.state).toBe("responded");
      const commitCmd = calls.find((cmd) => cmd.includes("commit"));
      expect(commitCmd).toBeDefined();
      if (signoff) {
        expect(commitCmd).toContain("-s");
      } else {
        expect(commitCmd).not.toContain("-s");
        expect(commitCmd).not.toContain("--signoff");
      }
    }
  });

  it("passes -s on green-gate CI fix commits when signoff is true and omits it when false", async () => {
    const failingStatus: PrStatus = {
      state: "open",
      url: pr.url,
      isDraft: true,
      checks: [
        {
          name: "CI / lint",
          status: "completed",
          conclusion: "failure",
          url: "https://github.com/o/r/actions/runs/1",
        },
      ],
    };

    for (const signoff of [true, false] as const) {
      const { backend, calls } = makeRecordingBackend();
      const deps: RespondDeps = {
        repoPath: "/repo",
        host: makeFakeHost({
          listOpenPrs: vi.fn(async () => [pr]),
          listComments: vi.fn(async () => []),
          getPrStatus: vi.fn(async () => failingStatus),
        }),
        backend,
        agent: doneAgent,
        watermarks: new MemoryWatermarkStore(),
        greenGateStore: new MemoryGreenGateStore(),
        baseBranch: "main",
        now: () => "2026-12-20T02:00:00Z",
      };
      const cfg: RespondConfig = {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: GUARDRAILS,
        review: { ...DEFAULT_REVIEW_GATE, settleWindowMs: 0 },
        signoff,
      };

      const results = await respondTick(deps, cfg);
      expect(results[0]?.state).toBe("responded");
      const commitCmd = calls.find((cmd) => cmd.includes("commit"));
      expect(commitCmd).toBeDefined();
      if (signoff) {
        expect(commitCmd).toContain("-s");
      } else {
        expect(commitCmd).not.toContain("-s");
        expect(commitCmd).not.toContain("--signoff");
      }
    }
  });

  it("passes --signoff (never -s) to git merge on clean merges when signoff is true and omits it when false", async () => {
    const mergeComment: PrComment = {
      id: "m1",
      author: "timothyjordan",
      body: MERGE_COMMAND_PHRASE,
      createdAt: "2026-12-20T03:00:00Z",
      authorAssociation: "OWNER",
    };

    for (const signoff of [true, false] as const) {
      let revParseCalls = 0;
      const { backend, calls } = makeRecordingBackend((cmd) => {
        if (cmd.includes("rev-parse") && cmd.includes("HEAD")) {
          revParseCalls += 1;
          return { ...ok, stdout: revParseCalls === 1 ? "aaa111\n" : "bbb222\n" };
        }
        return ok;
      });
      const deps: RespondDeps = {
        repoPath: "/repo",
        host: makeFakeHost({
          listOpenPrs: vi.fn(async () => [pr]),
          listComments: vi.fn(async () => [mergeComment]),
        }),
        backend,
        agent: doneAgent,
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      };
      const cfg: RespondConfig = {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: GUARDRAILS,
        signoff,
      };

      const results = await respondTick(deps, cfg);
      expect(results[0]?.state).toBe("responded");
      const mergeCmd = calls.find((cmd) => cmd.includes("merge"));
      expect(mergeCmd).toBeDefined();
      expect(mergeCmd).not.toContain("-s");
      if (signoff) {
        expect(mergeCmd).toContain("--signoff");
      } else {
        expect(mergeCmd).not.toContain("--signoff");
      }
    }
  });

  it("passes -s to git commit on conflict resolution when signoff is true and omits it when false", async () => {
    const mergeComment: PrComment = {
      id: "m2",
      author: "timothyjordan",
      body: MERGE_COMMAND_PHRASE,
      createdAt: "2026-12-20T04:00:00Z",
      authorAssociation: "OWNER",
    };

    for (const signoff of [true, false] as const) {
      const { backend, calls } = makeRecordingBackend((cmd) => {
        if (cmd.includes("merge")) return fail("CONFLICT");
        if (cmd.includes("diff") && cmd.includes("--diff-filter=U")) {
          return { ...ok, stdout: "src/a.ts\0" };
        }
        if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
          return fail();
        }
        return ok;
      });
      const deps: RespondDeps = {
        repoPath: "/repo",
        host: makeFakeHost({
          listOpenPrs: vi.fn(async () => [pr]),
          listComments: vi.fn(async () => [mergeComment]),
        }),
        backend,
        agent: doneAgent,
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      };
      const cfg: RespondConfig = {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: AGENT_CONFIG,
        guardrails: GUARDRAILS,
        signoff,
      };

      const results = await respondTick(deps, cfg);
      expect(results[0]?.state).toBe("responded");
      const commitCmd = calls.find((cmd) => cmd.includes("commit"));
      expect(commitCmd).toBeDefined();
      if (signoff) {
        expect(commitCmd).toContain("-s");
      } else {
        expect(commitCmd).not.toContain("-s");
        expect(commitCmd).not.toContain("--signoff");
      }
    }
  });
});

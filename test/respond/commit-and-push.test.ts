import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, GhostrailConfig, Guardrails } from "../../src/config/index.js";
import { buildRespondDeps } from "../../src/factory/build.js";
import { GlobalStore } from "../../src/global/store.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import type { GitHost, OpenPr, PrComment } from "../../src/publish/index.js";
import {
  MemoryGreenGateStore,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  commitAndPush,
  respondTick,
} from "../../src/respond/index.js";
import { GitCommitError, UnresolvedConflictError } from "../../src/respond/shared.js";
import type { RunEvent } from "../../src/store/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const fail = (stderr = "", stdout = ""): ExecResult => ({
  exitCode: 1,
  stdout,
  stderr,
  durationMs: 1,
  timedOut: false,
});

const workspace: Workspace = { id: "w1", backend: "fake", ref: "/tmp/w1", branch: "fix/tj-1" };

function makeBackend(execImpl: (cmd: readonly string[]) => ExecResult) {
  const provisions: ProvisionSpec[] = [];
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[]) => execImpl(cmd));
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(async (spec: ProvisionSpec) => {
      provisions.push(spec);
      return { id: "w1", backend: "fake", ref: "/tmp/w1", branch: spec.branch };
    }),
    exec,
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
  };
  return { backend, provisions, exec };
}

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 2,
};
const respondConfig: RespondConfig = {
  label: "ghostrail",
  selfLogins: ["ghostrail-bot"],
  agent: agentConfig,
  guardrails,
};

describe("commitAndPush error classification (AUD-021)", () => {
  it("returns false when nothing is staged and no merge is in progress", async () => {
    const { backend, exec } = makeBackend((cmd) => {
      if (cmd.includes("MERGE_HEAD")) return fail();
      return ok;
    });
    const committed = await commitAndPush(backend, workspace, "test commit");
    expect(committed).toBe(false);
    expect(exec.mock.calls.some(([, cmd]) => cmd.includes("commit"))).toBe(false);
  });

  it("commits when nothing is staged relative to HEAD but MERGE_HEAD is present", async () => {
    const { backend, exec } = makeBackend((cmd) => {
      // git diff --cached --quiet exits 0 (no diff vs HEAD), MERGE_HEAD exits 0 (merge in progress)
      if (cmd.includes("MERGE_HEAD")) return ok;
      return ok;
    });
    const committed = await commitAndPush(backend, workspace, "merge: resolve conflicts with main");
    expect(committed).toBe(true);
    expect(exec.mock.calls.some(([, cmd]) => cmd.includes("commit"))).toBe(true);
    expect(exec.mock.calls.some(([, cmd]) => cmd.includes("push"))).toBe(true);
  });

  it("checks only conflicted paths with --check after staging and rejects leftover markers", async () => {
    const order: string[] = [];
    let checkCmd: readonly string[] | undefined;
    const { backend, exec } = makeBackend((cmd) => {
      if (cmd.includes("diff") && cmd.includes("--diff-filter=U")) {
        order.push("diff-U");
        return { ...ok, stdout: "src/conflict.ts\0" };
      }
      if (cmd.includes("add")) order.push("add");
      if (cmd.includes("diff") && cmd.includes("--check")) {
        order.push("check");
        checkCmd = cmd;
        return {
          exitCode: 2,
          stdout: "src/conflict.ts:1: leftover conflict marker\n",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        };
      }
      if (cmd.includes("diff") && cmd.includes("-U0")) {
        return { ...ok, stdout: "+<<<<<<< HEAD\n" };
      }
      return ok;
    });
    await expect(commitAndPush(backend, workspace, "merge")).rejects.toThrow(
      /leftover conflict markers/,
    );
    expect(order).toEqual(["diff-U", "add", "check"]);
    expect(checkCmd).toContain("--literal-pathspecs");
    expect(checkCmd?.slice(-2)).toEqual(["--", "src/conflict.ts"]);
    expect(exec.mock.calls.some(([, cmd]) => cmd.includes("commit"))).toBe(false);
  });

  it("skips --check when no paths were conflicted before staging", async () => {
    const { backend, exec } = makeBackend((cmd) => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return fail();
      }
      return ok;
    });
    expect(await commitAndPush(backend, workspace, "docs: update")).toBe(true);
    expect(exec.mock.calls.some(([, cmd]) => cmd.includes("--check"))).toBe(false);
  });

  it("throws with stderr when changes are staged but git commit exits non-zero", async () => {
    const { backend } = makeBackend((cmd) => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return fail();
      }
      if (cmd.includes("commit")) {
        return fail("Author identity unknown");
      }
      return ok;
    });
    await expect(commitAndPush(backend, workspace, "fix: something")).rejects.toThrow(
      GitCommitError,
    );
  });

  it("advances watermark on GitCommitError in routeRespond so a second tick does not re-run the agent", async () => {
    const pr: OpenPr = { number: 12, url: "http://x/12", headBranch: "fix/commit-err" };
    const posted: { prNumber: number; body: string }[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [pr]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => [
        { author: "alice", body: "please tweak", createdAt: "2026-02-01T00:00:00Z" },
      ]),
      postComment: vi.fn(async (prNumber: number, body: string) => {
        posted.push({ prNumber, body });
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const { backend } = makeBackend((cmd) => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return fail();
      }
      if (cmd.includes("commit")) return fail("Author identity unknown");
      return ok;
    });
    const agentRun = vi.fn(async () => ({ status: "done" as const, summary: "fixed" }));
    const watermarks = new MemoryWatermarkStore();
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: agentRun },
      watermarks,
      baseBranch: "main",
    };

    const first = await respondTick(deps, respondConfig);
    expect(first[0]?.state).toBe("failed");
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain("Author identity unknown");
    expect(await watermarks.get(pr.number)).toBe("2026-02-01T00:00:00Z");

    const second = await respondTick(deps, respondConfig);
    expect(second[0]?.state).toBe("noop");
    expect(agentRun).toHaveBeenCalledTimes(1);
  });

  it("increments green-gate fixAttempts on GitCommitError so maxFixAttempts escalation can fire", async () => {
    const pr: OpenPr = { number: 13, url: "http://x/13", headBranch: "fix/gg-commit-err" };
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [pr]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({
        state: "open" as const,
        url: pr.url,
        checks: [{ name: "unit", status: "completed", conclusion: "failure" }],
      })),
      mergePr: vi.fn(async () => {}),
    };
    const { backend } = makeBackend((cmd) => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return fail();
      }
      if (cmd.includes("commit")) return fail("commit hook error");
      return ok;
    });
    const greenGateStore = new MemoryGreenGateStore();
    const agentRun = vi.fn(async () => ({ status: "done" as const, summary: "attempted fix" }));
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: { run: agentRun },
      watermarks: new MemoryWatermarkStore(),
      greenGateStore,
      baseBranch: "main",
      now: () => "2026-02-01T00:10:00Z",
    };
    const ggConfig: RespondConfig = {
      ...respondConfig,
      review: {
        waitForCi: true,
        reviewers: [],
        maxFixAttempts: 1,
        openAsDraftUntilGreen: false,
        settleWindowMs: 0,
      },
    };

    const first = await respondTick(deps, ggConfig);
    expect(first[0]?.state).toBe("failed");
    expect((await greenGateStore.get(pr.number))?.fixAttempts).toBe(1);

    // Second tick escalates because fixAttempts reached maxFixAttempts=1, without running agent again.
    const second = await respondTick(deps, ggConfig);
    expect(second[0]?.state).toBe("failed");
    expect(second[0]?.summary).toContain("escalated");
    expect(agentRun).toHaveBeenCalledTimes(1);
  });
});

describe("commitAndPush real git integration", () => {
  async function git(cwd: string, args: readonly string[]): Promise<ExecResult> {
    const res = await spawnCollect(["git", "-C", cwd, ...args]);
    if (res.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
    }
    return res;
  }

  function realBackend(workDir: string): Backend {
    return {
      kind: "real",
      provision: async () => {
        throw new Error("unused");
      },
      exec: async (_ws, cmd) => spawnCollect(cmd, { cwd: workDir }),
      stream: async () => ok,
      teardown: async () => {},
    };
  }

  async function initConflictedRepo(
    root: string,
    fileName = "file.txt",
  ): Promise<{ work: string; ws: Workspace }> {
    const bare = join(root, "origin.git");
    const work = join(root, "work");
    await mkdir(bare, { recursive: true });
    await mkdir(work, { recursive: true });

    await git(bare, ["init", "--bare", "-q", "-b", "main"]);
    await git(work, ["init", "-q", "-b", "main"]);
    await git(work, ["config", "user.email", "test@ghostrail.dev"]);
    await git(work, ["config", "user.name", "Ghostrail Test"]);
    await git(work, ["remote", "add", "origin", bare]);

    await writeFile(join(work, fileName), "base\n", "utf8");
    await git(work, ["add", "-A"]);
    await git(work, ["commit", "-q", "-m", "base"]);
    await git(work, ["push", "-q", "-u", "origin", "main"]);

    await git(work, ["checkout", "-q", "-b", "fix/conflict"]);
    await writeFile(join(work, fileName), "pr-branch\n", "utf8");
    await git(work, ["add", "-A"]);
    await git(work, ["commit", "-q", "-m", "pr edit"]);
    await git(work, ["push", "-q", "-u", "origin", "fix/conflict"]);

    await git(work, ["checkout", "-q", "main"]);
    await writeFile(join(work, fileName), "main-branch\n", "utf8");
    await git(work, ["add", "-A"]);
    await git(work, ["commit", "-q", "-m", "main edit"]);
    await git(work, ["push", "-q", "origin", "main"]);

    await git(work, ["checkout", "-q", "fix/conflict"]);
    const mergeRes = await spawnCollect(["git", "-C", work, "merge", "main", "--no-edit"]);
    expect(mergeRes.exitCode).not.toBe(0);

    return { work, ws: { id: "w", backend: "real", ref: work, branch: "fix/conflict" } };
  }

  it("commits a working-tree conflict resolution without requiring the agent to run git add", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-resolved-"));
    try {
      const { work, ws } = await initConflictedRepo(root);
      const headBefore = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      const backend = realBackend(work);

      // Agent edits file.txt in the working tree (keeping ours) WITHOUT running git add.
      await writeFile(join(work, "file.txt"), "pr-branch\n", "utf8");

      const committed = await commitAndPush(backend, ws, "merge: resolve conflicts with main");
      expect(committed).toBe(true);
      const headAfter = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      expect(headAfter).not.toBe(headBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a conflicted file that still contains conflict markers without committing", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-markers-"));
    try {
      const { work, ws } = await initConflictedRepo(root);
      const headBefore = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      const backend = realBackend(work);

      // Conflict markers are still present in file.txt.
      await expect(commitAndPush(backend, ws, "merge: conflict")).rejects.toThrow(
        /leftover conflict markers/,
      );
      expect((await git(work, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a conflicted non-ASCII filename (café.md) with leftover conflict markers as UnresolvedConflictError", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-unicode-"));
    try {
      const { work, ws } = await initConflictedRepo(root, "café.md");
      // Force core.quotePath=true to verify `-z` avoids C-quoting non-ASCII names.
      await git(work, ["config", "core.quotePath", "true"]);
      const headBefore = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      const backend = realBackend(work);

      await expect(commitAndPush(backend, ws, "merge: conflict")).rejects.toThrow(
        UnresolvedConflictError,
      );
      expect((await git(work, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a conflicted file with leftover markers even when the agent already ran git add, via knownConflictedPaths", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-prestaged-"));
    try {
      const { work, ws } = await initConflictedRepo(root, "conflict.txt");
      const headBefore = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      const backend = realBackend(work);

      // Simulate an agent running `git add` while conflict markers still remain.
      await git(work, ["add", "conflict.txt"]);

      await expect(commitAndPush(backend, ws, "merge: conflict", ["conflict.txt"])).rejects.toThrow(
        UnresolvedConflictError,
      );
      expect((await git(work, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("commits a previously conflicted README.md resolved to contain a Markdown ======= setext heading", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-resolved-setext-"));
    try {
      const { work, ws } = await initConflictedRepo(root, "README.md");
      const headBefore = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      const backend = realBackend(work);

      // Resolve the conflict cleanly with a legitimate Markdown setext heading (`=======`).
      await writeFile(join(work, "README.md"), "Title\n=======\n\nResolved body\n", "utf8");

      const committed = await commitAndPush(backend, ws, "merge: resolve README.md", ["README.md"]);
      expect(committed).toBe(true);
      const headAfter = (await git(work, ["rev-parse", "HEAD"])).stdout.trim();
      expect(headAfter).not.toBe(headBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("commits a non-conflicted Markdown file containing ======= heading underlines normally", async () => {
    const root = await mkdtemp(join(tmpdir(), "ghostrail-commit-markdown-"));
    try {
      const bare = join(root, "origin.git");
      const work = join(root, "work");
      await mkdir(bare, { recursive: true });
      await mkdir(work, { recursive: true });

      await git(bare, ["init", "--bare", "-q", "-b", "main"]);
      await git(work, ["init", "-q", "-b", "main"]);
      await git(work, ["config", "user.email", "test@ghostrail.dev"]);
      await git(work, ["config", "user.name", "Ghostrail Test"]);
      await git(work, ["remote", "add", "origin", bare]);

      await writeFile(join(work, "README.md"), "Title\n", "utf8");
      await git(work, ["add", "-A"]);
      await git(work, ["commit", "-q", "-m", "init"]);
      await git(work, ["push", "-q", "-u", "origin", "main"]);

      // Setext H1 heading uses ======= on its own line.
      await writeFile(join(work, "README.md"), "Title\n=======\n\nBody\n", "utf8");
      const ws: Workspace = { id: "w", backend: "real", ref: work, branch: "main" };
      const committed = await commitAndPush(realBackend(work), ws, "docs: add setext heading");
      expect(committed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("respondTick per-PR discovery error isolation (AUD-022)", () => {
  it("records a failed result for the failing PR and continues processing other open PRs", async () => {
    const pr1: OpenPr = { number: 1, url: "http://x/1", headBranch: "fix/a" };
    const pr2: OpenPr = { number: 2, url: "http://x/2", headBranch: "fix/b" };
    const posted: { prNumber: number; body: string }[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [pr1, pr2]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async (prNumber: number): Promise<PrComment[]> => {
        if (prNumber === 1) throw new Error("gh api 502 bad gateway");
        return [{ author: "alice", body: "please update", createdAt: "2026-02-01T00:00:00Z" }];
      }),
      postComment: vi.fn(async (prNumber: number, body: string) => {
        posted.push({ prNumber, body });
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const { backend } = makeBackend((cmd) =>
      cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet") ? fail() : ok,
    );
    const deps: RespondDeps = {
      repoPath: "/repo",
      host,
      backend,
      agent: {
        run: vi.fn(
          async (_ctx: AgentContext): Promise<AgentOutcome> => ({
            status: "done",
            summary: "updated pr 2",
          }),
        ),
      },
      watermarks: new MemoryWatermarkStore(),
      baseBranch: "main",
    };

    const results = await respondTick(deps, respondConfig);
    expect(results).toEqual([
      { prNumber: 1, state: "failed", summary: "gh api 502 bad gateway" },
      { prNumber: 2, state: "responded", summary: "updated pr 2" },
    ]);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.prNumber).toBe(2);
  });
});

describe("respond & merge provisioning parity and cost event emission (AUD-009, AUD-036)", () => {
  it("provisions respond and merge with repoSource + clone: true and stages artifacts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ghostrail-respond-parity-"));
    try {
      const globalStore = new GlobalStore(dir);
      await mkdir(join(dir, "artifacts"), { recursive: true });
      await writeFile(join(dir, "artifacts", "design.md"), "spec content", "utf8");

      const pr: OpenPr = { number: 9, url: "http://x/9", headBranch: "fix/parity" };
      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 0, url: "" })),
        listOpenPrs: vi.fn(async () => [pr]),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => [
          {
            author: "alice",
            body: "resolve conflicts and merge",
            createdAt: "2026-02-01T00:00:00Z",
          },
        ]),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr: vi.fn(async () => {}),
      };

      let unmergedChecks = 0;
      const { backend, provisions, exec } = makeBackend((cmd) => {
        if (cmd.includes("merge")) return fail("CONFLICT");
        if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
          return fail();
        }
        if (cmd.includes("diff") && cmd.includes("--diff-filter=U")) {
          unmergedChecks++;
          return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\n" } : ok;
        }
        return ok;
      });
      const events: RunEvent[] = [];
      const deps: RespondDeps = {
        repoPath: "/local/repo",
        repoSource: "https://github.com/org/repo.git",
        globalStore,
        artifacts: ["design.md"],
        host,
        backend,
        agent: {
          run: vi.fn(async () => ({ status: "done" as const, summary: "merged", costUsd: 0.42 })),
        },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      };

      const results = await respondTick(deps, respondConfig);
      expect(results[0]?.state).toBe("responded");
      expect(provisions[0]).toMatchObject({
        repoPath: "https://github.com/org/repo.git",
        clone: true,
        mode: "attach",
      });
      // Artifact staging wrote .ghostrail/artifacts/design.md via backend.exec
      expect(
        exec.mock.calls.some(([, cmd]) =>
          cmd.some((part) => part.includes(".ghostrail/artifacts/design.md")),
        ),
      ).toBe(true);
      // AUD-036: agent_finished event emitted with costUsd after resolveWithAgent
      expect(events.find((e) => e.type === "agent_finished")).toMatchObject({
        type: "agent_finished",
        status: "done",
        costUsd: 0.42,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("buildRespondDeps forwards factory.source, globalStore, and artifacts", () => {
    const globalStore = new GlobalStore("/tmp/fake-global");
    const cfg: GhostrailConfig = {
      factory: {
        name: "demo",
        baseBranch: "main",
        source: "https://github.com/org/repo.git",
      },
      source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
      backend: { kind: "local-worktree", managedCheckout: true },
      agent: { kind: "claude-code", prompt: "prompts/resolve.md", allowedTools: [] },
      gate: { commands: [] },
      output: {
        openPr: true,
        branchPrefix: "ghostrail",
        draft: true,
        autoMerge: false,
        commitType: "fix",
      },
      guardrails,
      artifacts: ["guide.md"],
    };
    const { deps } = buildRespondDeps(cfg, {
      repoPath: "/repo",
      stateDir: "/state",
      linearApiKey: "lin_key",
      lock: { acquire: async () => true, release: async () => {} },
      globalStore,
    });
    expect(deps.repoSource).toBe("https://github.com/org/repo.git");
    expect(deps.globalStore).toBe(globalStore);
    expect(deps.artifacts).toEqual(["guide.md"]);
  });
});

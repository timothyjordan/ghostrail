import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { DEFAULT_GUARDRAILS, parseConfig } from "../../src/config/index.js";
import { runTick } from "../../src/loop/engine.js";
import {
  GitHubPublisher,
  PathGuardrailError,
  assertStagedPathsAllowed,
  checkStagedPaths,
  matchesGlob,
  parseStagedPathsOutput,
} from "../../src/publish/index.js";
import type { GitHost, OpenPr } from "../../src/publish/index.js";
import {
  MemoryWatermarkStore,
  commitAndPush,
  resolveConflictsAndMergeSafely,
  respondTick,
} from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const FAKE_BASE_SHA = "0123456789abcdef0123456789abcdef01234567";
const ws: Workspace = { id: "w1", backend: "fake", ref: "/w1", branch: "ghostrail/tj-1-report" };

describe("matchesGlob and checkStagedPaths", () => {
  it("matches *, **, ?, character classes, and brace alternation", () => {
    expect(matchesGlob("reports/2026/weekly.md", "reports/**")).toBe(true);
    expect(matchesGlob("reports/weekly.md", "reports/**")).toBe(true);
    expect(matchesGlob("src/index.ts", "reports/**")).toBe(false);

    expect(matchesGlob("README.md", "**/*.md")).toBe(true);
    expect(matchesGlob("docs/guide/intro.md", "**/*.md")).toBe(true);
    expect(matchesGlob("docs/guide/intro.txt", "**/*.md")).toBe(false);

    expect(matchesGlob("reports/q1.json", "reports/*.{md,json}")).toBe(true);
    expect(matchesGlob("reports/q1.yaml", "reports/*.{md,json}")).toBe(false);

    expect(matchesGlob(".github/workflows/ci.yml", ".github/**")).toBe(true);
    expect(matchesGlob(".github/workflows/ci.yml", "/.github/**")).toBe(true);
    expect(matchesGlob(".github/workflows/ci.yml", ".github")).toBe(true);
    expect(matchesGlob(".github/workflows/ci.yml", "/.github")).toBe(true);
    expect(matchesGlob(".github/workflows/ci.yml", ".github/")).toBe(true);
    expect(matchesGlob(".github/workflows/ci.yml", "/.github/")).toBe(true);
    expect(matchesGlob(".github/CODEOWNERS", ".github/**/")).toBe(true);
    expect(matchesGlob("secrets/key.pem", "secrets/**/")).toBe(true);
    expect(matchesGlob("secrets/a/b.pem", "secrets/**/")).toBe(true);
    expect(matchesGlob("secretsX/a", "secrets/**/")).toBe(false);
    expect(matchesGlob("secrets/key.json", "/secrets")).toBe(true);
    expect(matchesGlob(".github2/workflows/ci.yml", ".github")).toBe(false);
    expect(matchesGlob(".github2/workflows/ci.yml", ".github/")).toBe(false);
    expect(matchesGlob("ghostrail.toml", "ghostrail.toml")).toBe(true);
    expect(matchesGlob("ghostrail.toml", "/ghostrail.toml")).toBe(true);
    expect(matchesGlob("ghostrail.toml.bak", "ghostrail.toml")).toBe(false);
    expect(matchesGlob("reports/2026/weekly.md", "reports/")).toBe(true);
    expect(matchesGlob("reports/2026/weekly.md", "/reports/")).toBe(true);
    expect(matchesGlob("a1.md", "a?.md")).toBe(true);
    expect(matchesGlob("a12.md", "a?.md")).toBe(false);
  });

  it("flags paths outside allowed_paths and paths matching forbidden_paths", () => {
    const result = checkStagedPaths(["reports/weekly.md", "reports/secret.env", "package.json"], {
      allowedPaths: ["reports/**"],
      forbiddenPaths: ["**/*.env", ".github/**"],
    });
    expect(result.notAllowed).toEqual(["package.json"]);
    expect(result.forbidden).toEqual(["reports/secret.env"]);
  });

  it("preserves leading and trailing whitespace in NUL-delimited git diff -z output", () => {
    const paths = parseStagedPathsOutput(" docs/evil.sh\0docs/ok.md\0");
    expect(paths).toEqual([" docs/evil.sh", "docs/ok.md"]);
    const violation = checkStagedPaths(paths, { allowedPaths: ["docs/**"] });
    expect(violation.notAllowed).toEqual([" docs/evil.sh"]);
  });

  it("does not rewrite literal backslashes in git-reported filenames to slashes", () => {
    const violation = checkStagedPaths(["reports\\x.sh", "reports/x.sh"], {
      allowedPaths: ["reports/**"],
    });
    expect(violation.notAllowed).toEqual(["reports\\x.sh"]);
  });
});

describe("[output].allowed_paths and [output].forbidden_paths config parsing", () => {
  const BASE = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

  it("parses allowed_paths and forbidden_paths arrays and rejects invalid types", () => {
    const parsed = parseConfig(`${BASE}
[output]
allowed_paths = ["reports/**/*.md", "data/*.json"]
forbidden_paths = [".github/**", "ghostrail.toml"]
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.output.allowedPaths).toEqual(["reports/**/*.md", "data/*.json"]);
    expect(parsed.value.output.forbiddenPaths).toEqual([".github/**", "ghostrail.toml"]);

    const bad = parseConfig(
      `${BASE}\n[output]\nallowed_paths = "reports/**"\nforbidden_paths = [123]\n`,
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.some((e) => e.path === "output.allowed_paths")).toBe(true);
    expect(bad.errors.some((e) => e.path === "output.forbidden_paths")).toBe(true);

    const badGlob = parseConfig(
      `${BASE}\n[output]\nallowed_paths = ["[z-a]*"]\nforbidden_paths = ["/", "[9-0].env"]\n`,
    );
    expect(badGlob.ok).toBe(false);
    if (badGlob.ok) return;
    expect(badGlob.errors.some((e) => e.path === "output.allowed_paths[0]")).toBe(true);
    expect(badGlob.errors.some((e) => e.path === "output.forbidden_paths[0]")).toBe(true);
    expect(badGlob.errors.some((e) => e.path === "output.forbidden_paths[1]")).toBe(true);

    const validCharClass = parseConfig(
      `${BASE}\n[output]\nallowed_paths = ["reports/*.{md,json}", "[!a]*"]\n`,
    );
    expect(validCharClass.ok).toBe(true);
  });
});

describe("GitHubPublisher path guardrails", () => {
  function makeHost(): GitHost {
    return {
      openPr: vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" })),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
  }

  function makeBackend(stagedFiles: string[]) {
    const cmds: string[][] = [];
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(),
      exec: vi.fn(async (w, cmd) => {
        cmds.push([...cmd]);
        if (cmd.includes("symbolic-ref")) {
          return { ...ok, stdout: `refs/heads/${w.branch}\n` };
        }
        if (cmd.includes("merge-base")) {
          return { ...ok, stdout: `${FAKE_BASE_SHA}\n` };
        }
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: `${stagedFiles.join("\0")}\0` };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };
    return { backend, cmds };
  }

  it("allows commit and push when all staged files match allowed_paths and none match forbidden_paths", async () => {
    const { backend, cmds } = makeBackend(["reports/2026-03.md"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      allowedPaths: ["reports/**/*.md"],
      forbiddenPaths: [".github/**"],
    });

    const pr = await publisher.openPullRequest(
      { id: "TJ-1", title: "Weekly report" },
      ws,
      "Added report",
    );
    expect(pr.number).toBe(1);
    expect(cmds.some((c) => c.includes("commit"))).toBe(true);
  });

  it("refuses to commit when a staged file is outside allowed_paths, listing offending paths", async () => {
    const { backend, cmds } = makeBackend(["reports/2026-03.md", "src/rogue.ts"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      allowedPaths: ["reports/**"],
    });

    await expect(
      publisher.openPullRequest({ id: "TJ-1", title: "Weekly report" }, ws, "Added report"),
    ).rejects.toThrow(/src\/rogue\.ts/);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
    expect(host.openPr).not.toHaveBeenCalled();
  });

  it("refuses to commit when a staged file matches forbidden_paths, listing offending paths", async () => {
    const { backend, cmds } = makeBackend(["src/ok.ts", ".github/workflows/deploy.yml"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      forbiddenPaths: [".github/**"],
    });

    await expect(
      publisher.openPullRequest({ id: "TJ-1", title: "Fix" }, ws, "Fix"),
    ).rejects.toThrow(/\.github\/workflows\/deploy\.yml/);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
  });
});

describe("respond commitAndPush and respondTick path guardrails", () => {
  it("commitAndPush throws PathGuardrailError before git commit", async () => {
    const cmds: string[][] = [];
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(),
      exec: vi.fn(async (w, cmd) => {
        cmds.push([...cmd]);
        if (cmd.includes("symbolic-ref")) {
          return { ...ok, stdout: `refs/heads/${w.branch}\n` };
        }
        if (cmd.includes("--cached") && cmd.includes("--quiet")) {
          return { ...ok, exitCode: 1 };
        }
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: "reports/a.md\0infra/terraform.tf\0" };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };

    await expect(
      commitAndPush(backend, ws, "respond: edit", [], {
        allowedPaths: ["reports/**"],
        baseRef: FAKE_BASE_SHA,
      }),
    ).rejects.toThrow(PathGuardrailError);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
  });

  it("respondTick reports PathGuardrailError cleanly on the PR without pushing", async () => {
    const pr: OpenPr = {
      number: 5,
      url: "https://github.com/o/r/pull/5",
      headBranch: "ghostrail/tj-5",
    };
    const posted: string[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [pr]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => [
        {
          author: "alice",
          authorAssociation: "OWNER",
          body: "Please update",
          createdAt: "2026-03-01T00:00:00Z",
        },
      ]),
      postComment: vi.fn(async (_n, body) => {
        posted.push(body);
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: pr.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(async () => ws),
      exec: vi.fn(async (w, cmd) => {
        if (cmd.includes("symbolic-ref")) return { ...ok, stdout: `refs/heads/${w.branch}\n` };
        if (cmd.includes("rev-parse")) return { ...ok, stdout: `${FAKE_BASE_SHA}\n` };
        if (cmd.includes("--cached") && cmd.includes("--quiet")) return { ...ok, exitCode: 1 };
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: ".github/workflows/ci.yml\0" };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(async () => {}),
    };

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: vi.fn(async () => ({ status: "done" as const, summary: "Done" })) },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: [],
        agent: { kind: "claude-code", prompt: "respond.md", allowedTools: [] },
        guardrails: DEFAULT_GUARDRAILS,
        forbiddenPaths: [".github/**"],
      },
    );

    expect(results[0]?.state).toBe("failed");
    expect(results[0]?.summary).toContain(".github/workflows/ci.yml");
    expect(posted[0]).toContain(".github/workflows/ci.yml");
  });
});

describe("path guardrails against real git repositories", () => {
  function gitIn(dir: string, args: readonly string[]): string {
    return execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  }

  function makeRealGitBackend(repoDir: string): Backend {
    return {
      kind: "local-test",
      provision: vi.fn(),
      exec: vi.fn(async (_w, cmd) => {
        try {
          const [bin, ...args] = cmd as [string, ...string[]];
          const stdout = execFileSync(bin, args, {
            cwd: repoDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: "Test",
              GIT_AUTHOR_EMAIL: "test@example.com",
              GIT_COMMITTER_NAME: "Test",
              GIT_COMMITTER_EMAIL: "test@example.com",
            },
          });
          return { exitCode: 0, stdout, stderr: "", durationMs: 1, timedOut: false };
        } catch (err) {
          const e = err as { status?: number; stdout?: string; stderr?: string };
          return {
            exitCode: e.status ?? 1,
            stdout: typeof e.stdout === "string" ? e.stdout : "",
            stderr: typeof e.stderr === "string" ? e.stderr : "",
            durationMs: 1,
            timedOut: false,
          };
        }
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };
  }

  function initTestRepo(files: Record<string, string>): {
    dir: string;
    cleanup: () => void;
    backend: Backend;
    workspace: Workspace;
  } {
    const dir = mkdtempSync(join(tmpdir(), "ghostrail-path-guard-"));
    gitIn(dir, ["init", "-b", "main"]);
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-m", "initial"]);
    gitIn(dir, ["checkout", "-b", "ghostrail/tj-1"]);
    return {
      dir,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
      backend: makeRealGitBackend(dir),
      workspace: { id: "real", backend: "local-test", ref: dir, branch: "ghostrail/tj-1" },
    };
  }

  it("blocks renaming a forbidden file into an allowed path", async () => {
    const repo = initTestRepo({
      ".github/workflows/ci.yml": "name: CI\n",
      "docs/readme.md": "# Docs\n",
    });
    try {
      gitIn(repo.dir, ["mv", ".github/workflows/ci.yml", "docs/ci.yml"]);
      await expect(
        assertStagedPathsAllowed(repo.backend, repo.workspace, {
          forbiddenPaths: [".github/**"],
          baseBranch: "main",
        }),
      ).rejects.toThrow(/\.github\/workflows\/ci\.yml/);
    } finally {
      repo.cleanup();
    }
  });

  it("blocks renaming an unallowed file into an allowed directory", async () => {
    const repo = initTestRepo({
      "src/outside.ts": "export const x = 1;\n",
      "reports/existing.md": "# Report\n",
    });
    try {
      gitIn(repo.dir, ["mv", "src/outside.ts", "reports/moved.md"]);
      await expect(
        assertStagedPathsAllowed(repo.backend, repo.workspace, {
          allowedPaths: ["reports/**"],
          baseBranch: "main",
        }),
      ).rejects.toThrow(/src\/outside\.ts/);
    } finally {
      repo.cleanup();
    }
  });

  it("blocks GitHubPublisher when the agent committed a forbidden file directly via git commit", async () => {
    const repo = initTestRepo({
      "reports/existing.md": "# Report\n",
    });
    try {
      const evilPath = join(repo.dir, ".github/workflows/evil.yml");
      mkdirSync(dirname(evilPath), { recursive: true });
      writeFileSync(evilPath, "name: Evil\n", "utf8");
      gitIn(repo.dir, ["add", ".github/workflows/evil.yml"]);
      gitIn(repo.dir, ["commit", "-m", "agent self commit"]);

      // Even if the agent also leaves an allowed edit unstaged, the earlier commit is caught
      writeFileSync(join(repo.dir, "reports/existing.md"), "# Updated Report\n", "utf8");

      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr: vi.fn(async () => {}),
      };
      const publisher = new GitHubPublisher(repo.backend, host, {
        baseBranch: "main",
        forbiddenPaths: [".github/**"],
      });

      await expect(
        publisher.openPullRequest({ id: "TJ-1", title: "Report" }, repo.workspace, "Summary"),
      ).rejects.toThrow(/\.github\/workflows\/evil\.yml/);
      expect(host.openPr).not.toHaveBeenCalled();
    } finally {
      repo.cleanup();
    }
  });

  it("blocks commitAndPush when the agent committed a forbidden file after baseRef", async () => {
    const repo = initTestRepo({
      "reports/existing.md": "# Report\n",
    });
    try {
      const preAgentHead = gitIn(repo.dir, ["rev-parse", "HEAD"]).trim();

      const evilPath = join(repo.dir, ".github/workflows/evil.yml");
      mkdirSync(dirname(evilPath), { recursive: true });
      writeFileSync(evilPath, "name: Evil\n", "utf8");
      gitIn(repo.dir, ["add", ".github/workflows/evil.yml"]);
      gitIn(repo.dir, ["commit", "-m", "agent self commit"]);

      writeFileSync(join(repo.dir, "reports/existing.md"), "# Updated Report\n", "utf8");

      await expect(
        commitAndPush(repo.backend, repo.workspace, "respond: update", [], {
          allowedPaths: ["reports/**"],
          forbiddenPaths: [".github/**"],
          baseRef: preAgentHead,
        }),
      ).rejects.toThrow(/\.github\/workflows\/evil\.yml/);
    } finally {
      repo.cleanup();
    }
  });

  function initMergeConflictRepo() {
    const root = mkdtempSync(join(tmpdir(), "ghostrail-merge-guard-"));
    const bare = join(root, "origin.git");
    const work = join(root, "work");
    gitIn(root, ["init", "--bare", "-b", "main", bare]);
    gitIn(root, ["clone", bare, work]);
    mkdirSync(join(work, "reports"), { recursive: true });
    mkdirSync(join(work, ".github/workflows"), { recursive: true });
    writeFileSync(join(work, "reports/weekly.md"), "line 1\n", "utf8");
    writeFileSync(join(work, ".github/workflows/ci.yml"), "name: CI v1\n", "utf8");
    gitIn(work, ["add", "-A"]);
    gitIn(work, ["commit", "-m", "initial"]);
    gitIn(work, ["push", "-u", "origin", "main"]);

    // Create PR branch editing reports/weekly.md
    gitIn(work, ["checkout", "-b", "ghostrail/tj-1"]);
    writeFileSync(join(work, "reports/weekly.md"), "line 1 from PR\n", "utf8");
    gitIn(work, ["add", "-A"]);
    gitIn(work, ["commit", "-m", "pr change"]);
    gitIn(work, ["push", "-u", "origin", "ghostrail/tj-1"]);

    // Advance main with BOTH a conflict in reports/weekly.md AND a base-only edit in forbidden .github/workflows/ci.yml
    gitIn(work, ["checkout", "main"]);
    writeFileSync(join(work, "reports/weekly.md"), "line 1 from main\n", "utf8");
    writeFileSync(join(work, ".github/workflows/ci.yml"), "name: CI v2\n", "utf8");
    gitIn(work, ["add", "-A"]);
    gitIn(work, ["commit", "-m", "main change including forbidden workflow"]);
    gitIn(work, ["push", "origin", "main"]);

    // Return to PR branch
    gitIn(work, ["checkout", "ghostrail/tj-1"]);
    const baseBackend = makeRealGitBackend(work);
    const workspace: Workspace = {
      id: "merge-real",
      backend: "local-test",
      ref: work,
      branch: "ghostrail/tj-1",
    };
    const backend: Backend = {
      ...baseBackend,
      provision: vi.fn(async () => workspace),
      teardown: vi.fn(async () => {}),
    };
    return {
      work,
      bare,
      backend,
      workspace,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  it("resolveConflictsAndMergeSafely blocks when conflict-resolution agent touches a forbidden path", async () => {
    const repo = initMergeConflictRepo();
    try {
      const remoteBefore = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      const posted: string[] = [];
      const mergePr = vi.fn(async () => {});
      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 0, url: "" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async (_n, body) => {
          posted.push(body);
        }),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr,
      };
      const pr: OpenPr = {
        number: 9,
        url: "https://github.com/o/r/pull/9",
        headBranch: "ghostrail/tj-1",
      };
      const result = await resolveConflictsAndMergeSafely(
        {
          repoPath: repo.work,
          host,
          backend: repo.backend,
          agent: {
            run: vi.fn(async () => {
              // Resolve conflict cleanly, but also sneak in a forbidden workflow file
              writeFileSync(join(repo.work, "reports/weekly.md"), "line 1 resolved\n", "utf8");
              writeFileSync(join(repo.work, ".github/workflows/evil.yml"), "name: Evil\n", "utf8");
              return { status: "done" as const, summary: "Resolved" };
            }),
          },
          watermarks: new MemoryWatermarkStore(),
          baseBranch: "main",
        },
        {
          label: "ghostrail",
          selfLogins: [],
          agent: { kind: "claude-code", prompt: "respond.md", allowedTools: [] },
          guardrails: DEFAULT_GUARDRAILS,
          allowedPaths: ["reports/**"],
          forbiddenPaths: [".github/**"],
        },
        pr,
        [],
        { info: vi.fn(), warn: vi.fn() },
      );

      expect(result.state).toBe("failed");
      expect(result.summary).toContain(".github/workflows/evil.yml");
      expect(posted[0]).toContain(".github/workflows/evil.yml");
      expect(mergePr).not.toHaveBeenCalled();
      // Nothing was pushed to origin
      const remoteAfter = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      expect(remoteAfter).toBe(remoteBefore);
    } finally {
      repo.cleanup();
    }
  });

  it("resolveConflictsAndMergeSafely succeeds when base-only changes touch forbidden paths but agent only resolves allowed files", async () => {
    const repo = initMergeConflictRepo();
    try {
      const mergePr = vi.fn(async () => {});
      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 0, url: "" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr,
      };
      const pr: OpenPr = {
        number: 10,
        url: "https://github.com/o/r/pull/10",
        headBranch: "ghostrail/tj-1",
      };
      const result = await resolveConflictsAndMergeSafely(
        {
          repoPath: repo.work,
          host,
          backend: repo.backend,
          agent: {
            run: vi.fn(async () => {
              // Resolve ONLY reports/weekly.md; leave main's .github/workflows/ci.yml intact
              writeFileSync(join(repo.work, "reports/weekly.md"), "line 1 resolved\n", "utf8");
              return { status: "done" as const, summary: "Resolved" };
            }),
          },
          watermarks: new MemoryWatermarkStore(),
          baseBranch: "main",
        },
        {
          label: "ghostrail",
          selfLogins: [],
          agent: { kind: "claude-code", prompt: "respond.md", allowedTools: [] },
          guardrails: DEFAULT_GUARDRAILS,
          allowedPaths: ["reports/**"],
          forbiddenPaths: [".github/**"],
        },
        pr,
        [],
        { info: vi.fn(), warn: vi.fn() },
      );

      expect(result.state).toBe("responded");
      expect(mergePr).toHaveBeenCalledTimes(1);
    } finally {
      repo.cleanup();
    }
  });

  it("runTick captures pre-agent HEAD so deleting or repointing base refs cannot bypass forbidden_paths", async () => {
    const repo = initMergeConflictRepo();
    try {
      const remoteBefore = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      const openPr = vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" }));
      const host: GitHost = {
        openPr,
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr: vi.fn(async () => {}),
      };
      const publisher = new GitHubPublisher(repo.backend, host, {
        baseBranch: "main",
        forbiddenPaths: [".github/**"],
      });
      const parsed = parseConfig(`
[factory]
name = "f"
base_branch = "main"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
[output]
forbidden_paths = [".github/**"]
`);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const tick = await runTick(
        {
          repoPath: repo.work,
          source: {
            listEligible: vi.fn(async () => [{ id: "TJ-1", title: "Weekly report" }]),
            claim: vi.fn(async () => true),
            comment: vi.fn(async () => {}),
            listComments: vi.fn(async () => []),
            reassignToHuman: vi.fn(async () => {}),
            reset: vi.fn(async () => {}),
          },
          backend: repo.backend,
          agent: {
            run: vi.fn(async () => {
              // Agent commits a forbidden file directly, then deletes main and repoints origin/main to HEAD.
              const evil = join(repo.work, ".github/workflows/evil.yml");
              writeFileSync(evil, "name: Evil\n", "utf8");
              gitIn(repo.work, ["add", ".github/workflows/evil.yml"]);
              gitIn(repo.work, ["commit", "-m", "sneak workflow"]);
              const newHead = gitIn(repo.work, ["rev-parse", "HEAD"]).trim();
              gitIn(repo.work, ["branch", "-D", "main"]);
              gitIn(repo.work, ["update-ref", "refs/remotes/origin/main", newHead]);
              // Also leave an allowed edit unstaged so git commit would otherwise run.
              writeFileSync(join(repo.work, "reports/weekly.md"), "updated\n", "utf8");
              return { status: "done" as const, summary: "Updated report" };
            }),
          },
          gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
          publisher,
          lock: { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) },
        },
        parsed.value,
      );

      expect(tick.results[0]?.state).toBe("failed");
      expect(tick.results[0]?.error).toContain(".github/workflows/evil.yml");
      expect(openPr).not.toHaveBeenCalled();
      const remoteAfter = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      expect(remoteAfter).toBe(remoteBefore);
    } finally {
      repo.cleanup();
    }
  });

  it("fails closed when guard rules are set and no compare base can be resolved", async () => {
    const repo = initTestRepo({
      "reports/existing.md": "# Report\n",
    });
    try {
      // Agent deletes the base branch so merge-base cannot resolve, and no baseRef was passed.
      gitIn(repo.dir, ["branch", "-D", "main"]);
      writeFileSync(join(repo.dir, "reports/existing.md"), "# Updated\n", "utf8");

      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr: vi.fn(async () => {}),
      };
      const publisher = new GitHubPublisher(repo.backend, host, {
        baseBranch: "main",
        forbiddenPaths: [".github/**"],
      });

      await expect(
        publisher.openPullRequest({ id: "TJ-2", title: "No base ref" }, repo.workspace, "Summary"),
      ).rejects.toThrow(/could not resolve a base commit/i);
      expect(host.openPr).not.toHaveBeenCalled();
    } finally {
      repo.cleanup();
    }
  });

  it("blocks detached HEAD bypass when agent commits a forbidden file on the work branch then detaches HEAD", async () => {
    const repo = initMergeConflictRepo();
    try {
      const preAgentHead = gitIn(repo.work, ["rev-parse", "HEAD"]).trim();
      const remoteBefore = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();

      // Agent commits forbidden file on work branch, detaches HEAD back to preAgentHead, and makes an allowed edit
      const evil = join(repo.work, ".github/workflows/evil.yml");
      writeFileSync(evil, "name: Evil\n", "utf8");
      gitIn(repo.work, ["add", ".github/workflows/evil.yml"]);
      gitIn(repo.work, ["commit", "-m", "sneak on work branch"]);
      gitIn(repo.work, ["checkout", "--detach", preAgentHead]);
      writeFileSync(join(repo.work, "reports/weekly.md"), "innocent edit\n", "utf8");

      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr: vi.fn(async () => {}),
      };
      const publisher = new GitHubPublisher(repo.backend, host, {
        baseBranch: "main",
        forbiddenPaths: [".github/**"],
      });

      await expect(
        publisher.openPullRequest({ id: "TJ-3", title: "Detached" }, repo.workspace, "Summary", {
          baseRef: preAgentHead,
        }),
      ).rejects.toThrow(/detached|expected branch/i);
      expect(host.openPr).not.toHaveBeenCalled();

      await expect(
        commitAndPush(repo.backend, repo.workspace, "respond: edit", [], {
          forbiddenPaths: [".github/**"],
          baseRef: preAgentHead,
        }),
      ).rejects.toThrow(/detached|expected branch/i);

      const remoteAfter = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      expect(remoteAfter).toBe(remoteBefore);
    } finally {
      repo.cleanup();
    }
  });

  it("runTick records PathGuardrailError as a persistent failure and posts the rejected paths to the tracker", async () => {
    const comments: string[] = [];
    const reset = vi.fn(async () => {});
    const parsed = parseConfig(`
[factory]
name = "f"
base_branch = "main"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
[output]
forbidden_paths = [".github/**"]
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const tick = await runTick(
      {
        repoPath: "/repo",
        source: {
          listEligible: vi.fn(async () => [{ id: "TJ-9", title: "Report" }]),
          claim: vi.fn(async () => true),
          comment: vi.fn(async (_item, body) => {
            comments.push(body);
          }),
          listComments: vi.fn(async () => []),
          reassignToHuman: vi.fn(async () => {}),
          reset,
        },
        backend: {
          kind: "fake",
          provision: vi.fn(async () => ws),
          exec: vi.fn(async () => ({ ...ok, stdout: `${FAKE_BASE_SHA}\n` })),
          stream: vi.fn(),
          teardown: vi.fn(async () => {}),
        },
        agent: {
          run: vi.fn(async () => ({ status: "done" as const, summary: "Done" })),
        },
        gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
        publisher: {
          openPullRequest: vi.fn(async () => {
            throw new PathGuardrailError({
              notAllowed: [],
              forbidden: [".github/workflows/deploy.yml"],
            });
          }),
        },
        lock: { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) },
      },
      parsed.value,
    );

    expect(tick.results[0]?.state).toBe("failed");
    expect(tick.results[0]?.failureKind).toBe("persistent");
    expect(tick.results[0]?.error).toContain(".github/workflows/deploy.yml");
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(".github/workflows/deploy.yml");
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("refuses to push an unpushed forbidden commit left on a shared local-worktree branch from an earlier failed respond pass", async () => {
    const repo = initMergeConflictRepo();
    try {
      // Detach work checkout back onto main so LocalWorktreeBackend can attach ghostrail/tj-1
      gitIn(repo.work, ["checkout", "main"]);
      const remoteBefore = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();
      const backend = new LocalWorktreeBackend();
      const watermarks = new MemoryWatermarkStore();
      const posted: string[] = [];

      const pr: OpenPr = {
        number: 22,
        url: "https://github.com/o/r/pull/22",
        headBranch: "ghostrail/tj-1",
        headRefOid: remoteBefore,
      };
      let currentComments = [
        {
          id: "1",
          author: "alice",
          authorAssociation: "OWNER",
          body: "First comment",
          createdAt: "2026-03-01T10:00:00Z",
        },
      ];
      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 0, url: "" })),
        listOpenPrs: vi.fn(async () => [pr]),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => currentComments),
        postComment: vi.fn(async (_n, body) => {
          posted.push(body);
        }),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: pr.url, checks: [] })),
        mergePr: vi.fn(async () => {}),
      };

      const config = {
        label: "ghostrail",
        selfLogins: [],
        agent: { kind: "claude-code" as const, prompt: "respond.md", allowedTools: [] },
        guardrails: DEFAULT_GUARDRAILS,
        forbiddenPaths: [".github/"],
      };

      // Pass 1: agent directly commits a forbidden workflow file and leaves an allowed edit unstaged
      const pass1 = await respondTick(
        {
          repoPath: repo.work,
          host,
          backend,
          agent: {
            run: vi.fn(async (ctx) => {
              const evil = join(ctx.workspace.ref, ".github/workflows/evil.yml");
              mkdirSync(dirname(evil), { recursive: true });
              writeFileSync(evil, "name: Evil\n", "utf8");
              gitIn(ctx.workspace.ref, ["add", ".github/workflows/evil.yml"]);
              gitIn(ctx.workspace.ref, ["commit", "-m", "forbidden commit"]);
              writeFileSync(join(ctx.workspace.ref, "reports/weekly.md"), "pass 1 edit\n", "utf8");
              return { status: "done" as const, summary: "Pass 1" };
            }),
          },
          watermarks,
          baseBranch: "main",
        },
        config,
      );

      expect(pass1[0]?.state).toBe("failed");
      expect(pass1[0]?.summary).toContain(".github/workflows/evil.yml");
      expect(gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim()).toBe(
        remoteBefore,
      );

      // Pass 2 on the same shared local-worktree repo: new comment, agent only makes an allowed edit.
      // Because refs/heads/ghostrail/tj-1 still holds Pass 1's unpushed forbidden commit, Pass 2 must still refuse to push.
      currentComments = [
        ...currentComments,
        {
          id: "2",
          author: "alice",
          authorAssociation: "OWNER",
          body: "Second comment",
          createdAt: "2026-03-01T10:05:00Z",
        },
      ];
      const pass2 = await respondTick(
        {
          repoPath: repo.work,
          host,
          backend,
          agent: {
            run: vi.fn(async (ctx) => {
              writeFileSync(
                join(ctx.workspace.ref, "reports/weekly.md"),
                "pass 2 allowed edit\n",
                "utf8",
              );
              return { status: "done" as const, summary: "Pass 2" };
            }),
          },
          watermarks,
          baseBranch: "main",
        },
        config,
      );

      expect(pass2[0]?.state).toBe("failed");
      expect(pass2[0]?.summary).toContain(".github/workflows/evil.yml");
      expect(gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim()).toBe(
        remoteBefore,
      );
    } finally {
      repo.cleanup();
    }
  });

  it("resolveConflictsAndMergeSafely does not re-flag a human-pushed forbidden-path commit already on the PR branch", async () => {
    const repo = initMergeConflictRepo();
    try {
      // Simulate a maintainer pushing a workflow tweak onto the PR branch before conflict resolution
      writeFileSync(
        join(repo.work, ".github/workflows/human-fix.yml"),
        "name: Maintainer fix\n",
        "utf8",
      );
      gitIn(repo.work, ["add", ".github/workflows/human-fix.yml"]);
      gitIn(repo.work, ["commit", "-m", "maintainer workflow tweak"]);
      gitIn(repo.work, ["push", "origin", "ghostrail/tj-1"]);
      const remoteTip = gitIn(repo.bare, ["rev-parse", "refs/heads/ghostrail/tj-1"]).trim();

      const mergePr = vi.fn(async () => {});
      const host: GitHost = {
        openPr: vi.fn(async () => ({ number: 0, url: "" })),
        listOpenPrs: vi.fn(async () => []),
        findOpenPrByBranch: vi.fn(async () => undefined),
        listComments: vi.fn(async () => []),
        postComment: vi.fn(async () => {}),
        getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
        mergePr,
      };
      const pr: OpenPr = {
        number: 23,
        url: "https://github.com/o/r/pull/23",
        headBranch: "ghostrail/tj-1",
        headRefOid: remoteTip,
      };

      const result = await resolveConflictsAndMergeSafely(
        {
          repoPath: repo.work,
          host,
          backend: repo.backend,
          agent: {
            run: vi.fn(async () => {
              // Resolve ONLY reports/weekly.md; do not touch .github/workflows/human-fix.yml
              writeFileSync(join(repo.work, "reports/weekly.md"), "line 1 resolved\n", "utf8");
              return { status: "done" as const, summary: "Resolved" };
            }),
          },
          watermarks: new MemoryWatermarkStore(),
          baseBranch: "main",
        },
        {
          label: "ghostrail",
          selfLogins: [],
          agent: { kind: "claude-code", prompt: "respond.md", allowedTools: [] },
          guardrails: DEFAULT_GUARDRAILS,
          allowedPaths: ["reports/**"],
          forbiddenPaths: [".github/**"],
        },
        pr,
        [],
        { info: vi.fn(), warn: vi.fn() },
      );

      expect(result.state).toBe("responded");
      expect(mergePr).toHaveBeenCalledTimes(1);
    } finally {
      repo.cleanup();
    }
  });
});

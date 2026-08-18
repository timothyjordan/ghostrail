/**
 * Adversarial tests for `gitStageAllArgs`, written from the spec only.
 *
 * The acceptance criteria are about what happens when the returned invocations
 * are actually RUN, so most of these tests build a throwaway git repo, run the
 * returned argument vectors in order with `git`, and assert on the exit codes
 * and on the resulting staged set.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { SCRATCH_DIR, gitStageAllArgs } from "../../src/publish/githost.js";

/** The well-known hash of git's empty tree, used as a diff base on unborn HEAD. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const TEST_TIMEOUT = 30_000;

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }
});

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
};

interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Run git, capturing the exit code instead of throwing. */
function tryGit(cwd: string, args: readonly string[]): GitResult {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      env: gitEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: Buffer | string; stderr?: Buffer | string };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      stdout: e.stdout ? e.stdout.toString() : "",
      stderr: e.stderr ? e.stderr.toString() : "",
    };
  }
}

/** Run git for test setup; blow up loudly if setup itself fails. */
function git(cwd: string, args: readonly string[]): string {
  const res = tryGit(cwd, args);
  if (res.status !== 0) {
    throw new Error(`setup: git ${args.join(" ")} exited ${res.status}\n${res.stderr}`);
  }
  return res.stdout;
}

function write(dir: string, rel: string, content: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function initRepo(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `stage-all-${name}-`));
  tmpDirs.push(dir);
  const real = fs.realpathSync(dir);
  git(real, ["init", "-q"]);
  git(real, ["config", "user.email", "factory@example.test"]);
  git(real, ["config", "user.name", "Ghostrail Test"]);
  git(real, ["config", "commit.gpgsign", "false"]);
  git(real, ["config", "core.autocrlf", "false"]);
  return real;
}

function hasHead(cwd: string): boolean {
  return tryGit(cwd, ["rev-parse", "--verify", "-q", "HEAD"]).status === 0;
}

function diffBase(cwd: string): string {
  return hasHead(cwd) ? "HEAD" : EMPTY_TREE;
}

/** Read an element that must exist; a missing one fails the test loudly. */
function at<T>(items: readonly T[], index: number, what: string): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`expected ${what} at index ${index}, but there was none`);
  }
  return value;
}

/** Paths currently staged relative to HEAD (or the empty tree on unborn HEAD). */
function stagedPaths(cwd: string): string[] {
  const out = git(cwd, ["diff", "--cached", "--no-renames", "--name-only", "-z", diffBase(cwd)]);
  return out.split("\0").filter((p) => p.length > 0);
}

/** Staged entries as `{ status, path }`, so deletions are visible as `D`. */
function stagedStatus(cwd: string): Array<{ status: string; path: string }> {
  const out = git(cwd, ["diff", "--cached", "--no-renames", "--name-status", "-z", diffBase(cwd)]);
  const parts = out.split("\0").filter((p) => p.length > 0);
  const entries: Array<{ status: string; path: string }> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    entries.push({
      status: at(parts, i, "a staged status letter"),
      path: at(parts, i + 1, "a staged path"),
    });
  }
  return entries;
}

/** Run the unit's invocations in order, collecting every exit code. */
function runStaging(cwd: string): Array<{ args: string[]; status: number; stderr: string }> {
  return gitStageAllArgs().map((args) => {
    const res = tryGit(cwd, args);
    return { args, status: res.status, stderr: res.stderr };
  });
}

function expectAllExitZero(
  results: Array<{ args: string[]; status: number; stderr: string }>,
): void {
  const failures = results
    .filter((r) => r.status !== 0)
    .map((r) => `git ${r.args.join(" ")} -> exit ${r.status}\n${r.stderr}`);
  expect(failures, `every returned invocation must exit 0:\n${failures.join("\n")}`).toEqual([]);
}

function scratchPaths(paths: readonly string[]): string[] {
  return paths.filter((p) => p === SCRATCH_DIR || p.startsWith(`${SCRATCH_DIR}/`));
}

describe("gitStageAllArgs: shape and purity", () => {
  it("returns a non-empty list of string argument vectors", () => {
    const invocations = gitStageAllArgs();
    expect(Array.isArray(invocations)).toBe(true);
    expect(invocations.length).toBeGreaterThan(0);
    for (const args of invocations) {
      expect(Array.isArray(args)).toBe(true);
      expect(args.length).toBeGreaterThan(0);
      for (const arg of args) {
        expect(typeof arg).toBe("string");
      }
    }
  });

  it("is pure: calling it twice returns equal values", () => {
    expect(gitStageAllArgs()).toEqual(gitStageAllArgs());
  });

  it("does not leak state: mutating the result does not change the next call", () => {
    const first = gitStageAllArgs();
    const snapshot = first.map((args) => [...args]);
    first.push(["push", "--force"]);
    at(first, 0, "a returned invocation").push("--force");
    expect(gitStageAllArgs()).toEqual(snapshot);
  });

  it("never includes the literal `git` as an argument", () => {
    for (const args of gitStageAllArgs()) {
      expect(args).not.toContain("git");
    }
  });

  it("never returns an `:(exclude)` or `:!` magic pathspec", () => {
    for (const args of gitStageAllArgs()) {
      for (const arg of args) {
        expect(arg).not.toContain(":(exclude");
        expect(arg).not.toContain(":!");
        expect(arg).not.toContain(":^");
      }
    }
  });

  it("never force-adds ignored paths", () => {
    for (const args of gitStageAllArgs()) {
      expect(args).not.toContain("--force");
      for (const arg of args) {
        // short-option clusters such as `-f` or `-Af`
        if (arg.startsWith("-") && !arg.startsWith("--")) {
          expect(arg).not.toMatch(/^-[A-Za-z]*f/);
        }
      }
    }
  });

  it("never uses `git rm` to drop the scratch dir", () => {
    for (const args of gitStageAllArgs()) {
      expect(args).not.toContain("rm");
      expect(args.join(" ")).not.toContain("rm --cached");
    }
  });

  it("refers to the exported scratch dir name rather than a different hard-coded name", () => {
    expect(SCRATCH_DIR).toBe(".ghostrail");
    const flat = gitStageAllArgs().flat();
    const mentions = flat.filter((arg) => arg.includes(SCRATCH_DIR));
    expect(mentions.length).toBeGreaterThan(0);
    const scratchish = flat.filter((arg) => /ghostrail|scratch/i.test(arg));
    for (const arg of scratchish) {
      expect(arg).toContain(SCRATCH_DIR);
    }
  });
});

describe("gitStageAllArgs: repo whose .gitignore lists the scratch dir", () => {
  /** Committed baseline + an agent's create/modify/delete + a populated scratch dir. */
  function buildIgnoredScratchRepo(name: string): string {
    const dir = initRepo(name);
    write(dir, ".gitignore", `${SCRATCH_DIR}/\nnode_modules/\n`);
    write(dir, "src/keep.ts", "export const keep = 1;\n");
    write(dir, "src/stale.ts", "export const stale = true;\n");
    write(dir, "docs/notes with space.md", "old notes\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "baseline"]);

    // the agent's work
    write(dir, "src/keep.ts", "export const keep = 2;\n");
    write(dir, "src/new.ts", "export const added = true;\n");
    write(dir, "docs/notes with space.md", "new notes\n");
    fs.rmSync(path.join(dir, "src/stale.ts"));

    // the factory's scratch dir
    write(dir, `${SCRATCH_DIR}/result.json`, '{"ok":true}\n');
    write(dir, `${SCRATCH_DIR}/artifacts/report.md`, "internal\n");
    return dir;
  }

  it(
    "every returned invocation exits 0",
    () => {
      const dir = buildIgnoredScratchRepo("ignored-exit");
      expectAllExitZero(runStaging(dir));
    },
    TEST_TIMEOUT,
  );

  it(
    "stages the agent's created, modified, and deleted files",
    () => {
      const dir = buildIgnoredScratchRepo("ignored-staged");
      expectAllExitZero(runStaging(dir));

      const entries = stagedStatus(dir);
      const byPath = new Map(entries.map((e) => [e.path, e.status]));
      expect(byPath.get("src/new.ts")).toBe("A");
      expect(byPath.get("src/keep.ts")).toBe("M");
      expect(byPath.get("src/stale.ts")).toBe("D");
      expect(byPath.get("docs/notes with space.md")).toBe("M");
    },
    TEST_TIMEOUT,
  );

  it(
    "stages nothing under the scratch dir",
    () => {
      const dir = buildIgnoredScratchRepo("ignored-scratch");
      expectAllExitZero(runStaging(dir));
      expect(scratchPaths(stagedPaths(dir))).toEqual([]);
      expect(git(dir, ["ls-files", "--cached", "--", SCRATCH_DIR]).trim()).toBe("");
    },
    TEST_TIMEOUT,
  );

  it(
    "does not reproduce the single `git add -A -- . :(exclude).ghostrail` failure",
    () => {
      const dir = buildIgnoredScratchRepo("ignored-control");
      // The failure this contract exists to avoid, per the spec.
      const control = tryGit(dir, ["add", "-A", "--", ".", `:(exclude)${SCRATCH_DIR}`]);
      expect(control.status).toBe(1);

      // Nothing returned may look like that invocation, and nothing returned may fail.
      const dir2 = buildIgnoredScratchRepo("ignored-control-2");
      expectAllExitZero(runStaging(dir2));
    },
    TEST_TIMEOUT,
  );

  it(
    "leaves a scratch path outside the scratch dir alone (only paths under it are excluded)",
    () => {
      const dir = buildIgnoredScratchRepo("ignored-lookalike");
      write(dir, ".ghostrailrc", "keep me\n");
      write(dir, "docs/ghostrail.md", "public docs\n");
      expectAllExitZero(runStaging(dir));

      const staged = stagedPaths(dir);
      expect(staged).toContain(".ghostrailrc");
      expect(staged).toContain("docs/ghostrail.md");
      expect(scratchPaths(staged)).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});

describe("gitStageAllArgs: repo that does not ignore the scratch dir", () => {
  it(
    "exits 0 and keeps the untracked scratch dir out of the staged set",
    () => {
      const dir = initRepo("unignored");
      write(dir, "README.md", "hello\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "baseline"]);

      write(dir, "README.md", "hello again\n");
      write(dir, "src/feature.ts", "export const feature = 1;\n");
      write(dir, `${SCRATCH_DIR}/result.json`, '{"ok":true}\n');

      expectAllExitZero(runStaging(dir));

      const staged = stagedPaths(dir);
      expect(staged).toContain("README.md");
      expect(staged).toContain("src/feature.ts");
      expect(scratchPaths(staged)).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});

describe("gitStageAllArgs: scratch path tracked in HEAD and modified", () => {
  function buildTrackedScratchRepo(name: string): string {
    const dir = initRepo(name);
    write(dir, "src/app.ts", "export const app = 1;\n");
    write(dir, `${SCRATCH_DIR}/result.json`, '{"version":1}\n');
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "baseline with tracked scratch"]);
    expect(git(dir, ["ls-files", "--cached", "--", SCRATCH_DIR]).trim()).not.toBe("");

    write(dir, "src/app.ts", "export const app = 2;\n");
    write(dir, `${SCRATCH_DIR}/result.json`, '{"version":2}\n');
    return dir;
  }

  it(
    "exits 0 for every invocation",
    () => {
      const dir = buildTrackedScratchRepo("tracked-exit");
      expectAllExitZero(runStaging(dir));
    },
    TEST_TIMEOUT,
  );

  it(
    "stages neither the scratch modification nor a deletion of it",
    () => {
      const dir = buildTrackedScratchRepo("tracked-staged");
      expectAllExitZero(runStaging(dir));

      const entries = stagedStatus(dir);
      const scratchEntries = entries.filter(
        (e) => e.path === SCRATCH_DIR || e.path.startsWith(`${SCRATCH_DIR}/`),
      );
      expect(scratchEntries).toEqual([]);
      expect(entries.map((e) => e.path)).toContain("src/app.ts");
    },
    TEST_TIMEOUT,
  );

  it(
    "leaves the tracked scratch path tracked and on disk",
    () => {
      const dir = buildTrackedScratchRepo("tracked-intact");
      expectAllExitZero(runStaging(dir));

      expect(git(dir, ["ls-files", "--cached", "--", SCRATCH_DIR]).trim()).toContain(
        `${SCRATCH_DIR}/result.json`,
      );
      expect(fs.existsSync(path.join(dir, SCRATCH_DIR, "result.json"))).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    "produces a commit that carries the agent's work and not the scratch change",
    () => {
      const dir = buildTrackedScratchRepo("tracked-commit");
      expectAllExitZero(runStaging(dir));
      git(dir, ["commit", "-q", "-m", "agent work"]);

      const changed = git(dir, ["diff", "--no-renames", "--name-only", "-z", "HEAD~1", "HEAD"])
        .split("\0")
        .filter((p) => p.length > 0);
      expect(changed).toContain("src/app.ts");
      expect(scratchPaths(changed)).toEqual([]);
      expect(git(dir, ["show", `HEAD:${SCRATCH_DIR}/result.json`])).toContain('"version":1');
    },
    TEST_TIMEOUT,
  );
});

describe("gitStageAllArgs: repo with no scratch dir at all", () => {
  it(
    "exits 0 and stages the agent's work",
    () => {
      const dir = initRepo("no-scratch");
      write(dir, "src/app.ts", "export const app = 1;\n");
      write(dir, "src/gone.ts", "export const gone = true;\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "baseline"]);

      write(dir, "src/app.ts", "export const app = 2;\n");
      write(dir, "src/added.ts", "export const added = 1;\n");
      fs.rmSync(path.join(dir, "src/gone.ts"));
      expect(fs.existsSync(path.join(dir, SCRATCH_DIR))).toBe(false);

      expectAllExitZero(runStaging(dir));

      const byPath = new Map(stagedStatus(dir).map((e) => [e.path, e.status]));
      expect(byPath.get("src/app.ts")).toBe("M");
      expect(byPath.get("src/added.ts")).toBe("A");
      expect(byPath.get("src/gone.ts")).toBe("D");
    },
    TEST_TIMEOUT,
  );
});

describe("gitStageAllArgs: unborn HEAD (freshly initialized repo, no commits)", () => {
  it(
    "exits 0 and stages the work without staging the scratch dir",
    () => {
      const dir = initRepo("unborn");
      write(dir, "src/app.ts", "export const app = 1;\n");
      write(dir, "README.md", "new project\n");
      write(dir, `${SCRATCH_DIR}/result.json`, '{"ok":true}\n');
      expect(hasHead(dir)).toBe(false);

      expectAllExitZero(runStaging(dir));

      const staged = stagedPaths(dir);
      expect(staged).toContain("src/app.ts");
      expect(staged).toContain("README.md");
      expect(scratchPaths(staged)).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    "exits 0 on an unborn HEAD whose .gitignore lists the scratch dir",
    () => {
      const dir = initRepo("unborn-ignored");
      write(dir, ".gitignore", `${SCRATCH_DIR}/\n`);
      write(dir, "src/app.ts", "export const app = 1;\n");
      write(dir, `${SCRATCH_DIR}/result.json`, '{"ok":true}\n');
      expect(hasHead(dir)).toBe(false);

      expectAllExitZero(runStaging(dir));

      const staged = stagedPaths(dir);
      expect(staged).toContain("src/app.ts");
      expect(staged).toContain(".gitignore");
      expect(scratchPaths(staged)).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    "exits 0 on an empty repo with nothing to stage",
    () => {
      const dir = initRepo("unborn-empty");
      expectAllExitZero(runStaging(dir));
      expect(stagedPaths(dir)).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});

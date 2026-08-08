import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  Workspace,
} from "../../src/backend/types.js";
import type { WorkItem } from "../../src/loop/ports.js";
import type { GitHost, PrRef, PrSpec } from "../../src/publish/githost.js";
import { SCRATCH_DIR, gitAddAllArgs } from "../../src/publish/githost.js";
import { GitHubPublisher, type PublisherOptions } from "../../src/publish/github-publisher.js";

/** A Backend that records every exec command and always succeeds (exit 0). */
function makeBackend(): { backend: Backend; execCalls: string[][] } {
  const execCalls: string[][] = [];
  const ok = (): ExecResult => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 0,
    timedOut: false,
  });
  const backend: Backend = {
    kind: "fake",
    async provision(_spec: ProvisionSpec): Promise<Workspace> {
      throw new Error("provision should not be called");
    },
    async exec(
      _workspace: Workspace,
      command: readonly string[],
      _options?: ExecOptions,
    ): Promise<ExecResult> {
      execCalls.push([...command]);
      return ok();
    },
    async stream(
      _workspace: Workspace,
      command: readonly string[],
      _onLog: (line: LogLine) => void,
      _options?: ExecOptions,
    ): Promise<ExecResult> {
      execCalls.push([...command]);
      return ok();
    },
    async teardown(_workspace: Workspace): Promise<void> {},
  };
  return { backend, execCalls };
}

/** A GitHost that returns a fixed PrRef. */
function makeHost(): GitHost {
  return {
    async openPr(_spec: PrSpec): Promise<PrRef> {
      return { number: 1, url: "https://github.com/o/r/pull/1" };
    },
    async listOpenPrs() {
      return [];
    },
    async listComments() {
      return [];
    },
    async postComment() {},
  };
}

/** The recorded `git add ...` invocation, if any. */
function gitAddCall(execCalls: string[][]): string[] | undefined {
  return execCalls.find((call) => call.includes("git") && call.includes("add"));
}

const item: WorkItem = { id: "TJ-1", title: "Fix the bug", url: "http://tracker/TJ-1" };
const workspace: Workspace = {
  id: "ws-1",
  backend: "fake",
  ref: "/tmp/ws-1",
  branch: "fix/tj-1-x",
};

const tempDirs: string[] = [];

/** Create a temp git repo with one committed file (`tracked.txt`). */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ghostrail-scratch-"));
  tempDirs.push(dir);
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test User");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "tracked.txt"), "original\n");
  git("add", "tracked.txt");
  git("commit", "-q", "-m", "initial");
  // Dirty the tracked file and drop a factory scratch artifact alongside it.
  writeFileSync(join(dir, "tracked.txt"), "modified\n");
  mkdirSync(join(dir, SCRATCH_DIR), { recursive: true });
  writeFileSync(join(dir, SCRATCH_DIR, "result.json"), '{"status":"done"}\n');
  return dir;
}

/** Paths currently staged in `dir`. */
function stagedPaths(dir: string): string[] {
  return execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: dir, encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("SCRATCH_DIR", () => {
  it("is the factory scratch directory name", () => {
    expect(SCRATCH_DIR).toBe(".ghostrail");
  });
});

describe("gitAddAllArgs", () => {
  it("stages everything except the scratch dir", () => {
    const args = gitAddAllArgs();

    expect(args[0]).toBe("add");
    expect(args).toContain("-A");
    expect(args).toContain(`:(exclude)${SCRATCH_DIR}`);
    // The args must not carry the leading "git" themselves.
    expect(args).not.toContain("git");
  });
});

describe("gitAddAllArgs against real git", () => {
  it("stages the modified file but nothing under the scratch dir", () => {
    const dir = makeRepo();

    execFileSync("git", gitAddAllArgs(), { cwd: dir });

    const staged = stagedPaths(dir);
    expect(staged).toContain("tracked.txt");
    expect(staged.filter((p) => p.startsWith(`${SCRATCH_DIR}/`))).toEqual([]);
    expect(staged.some((p) => p.includes(SCRATCH_DIR))).toBe(false);
  });

  it("control: a bare `git add -A` does stage the scratch dir", () => {
    const dir = makeRepo();

    execFileSync("git", ["add", "-A"], { cwd: dir });

    const staged = stagedPaths(dir);
    expect(staged).toContain("tracked.txt");
    expect(staged).toContain(`${SCRATCH_DIR}/result.json`);
  });
});

describe("GitHubPublisher.openPullRequest", () => {
  it("stages with the scratch-dir exclude pathspec, not a bare `git add -A`", async () => {
    const { backend, execCalls } = makeBackend();
    const options: PublisherOptions = { baseBranch: "main" };

    await new GitHubPublisher(backend, makeHost(), options).openPullRequest(
      item,
      workspace,
      "summary",
    );

    const add = gitAddCall(execCalls);
    expect(add).toBeDefined();
    expect(add).toContain(`:(exclude)${SCRATCH_DIR}`);
    // A bare `git add -A` (no exclude) would commit the factory's own scratch dir.
    expect(add).not.toEqual(["git", "add", "-A"]);
  });
});

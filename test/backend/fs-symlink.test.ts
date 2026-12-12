import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSafeWorkspaceRelativePath, writeWorkspaceFile } from "../../src/backend/fs.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { Workspace } from "../../src/backend/types.js";

/** Build a throwaway git repo on `main` with a committed README.md. */
async function makeSourceRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-fssym-repo-"));
  const steps: string[][] = [
    ["git", "-C", dir, "init", "-q", "-b", "main"],
    ["git", "-C", dir, "config", "user.email", "test@ghostrail.dev"],
    ["git", "-C", dir, "config", "user.name", "Ghostrail Test"],
    ["sh", "-c", `printf 'init' > ${JSON.stringify(join(dir, "README.md"))}`],
    ["git", "-C", dir, "add", "-A"],
    ["git", "-C", dir, "commit", "-q", "-m", "init"],
  ];
  for (const step of steps) {
    const r = await spawnCollect(step);
    if (r.exitCode !== 0) throw new Error(`repo setup failed: ${r.stderr.trim()}`);
  }
  return dir;
}

describe("assertSafeWorkspaceRelativePath", () => {
  it("accepts normal workspace relative paths", () => {
    expect(() => assertSafeWorkspaceRelativePath(".ghostrail/prompt.md")).not.toThrow();
    expect(() => assertSafeWorkspaceRelativePath("CHANGE.txt")).not.toThrow();
    expect(() => assertSafeWorkspaceRelativePath("a/b/c.txt")).not.toThrow();
  });

  it("rejects empty paths, NUL bytes, absolute paths, and '..' segments", () => {
    expect(() => assertSafeWorkspaceRelativePath("")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("a\0b")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("/tmp/abs")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("\\tmp\\abs")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("../escape")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("a/../b")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("a\\..\\b")).toThrow();
    expect(() => assertSafeWorkspaceRelativePath("..")).toThrow();
  });
});

describe("writeWorkspaceFile symlink and traversal containment", () => {
  let repoDir: string;
  let outsideDir: string;
  let backend: LocalWorktreeBackend;
  let workspace: Workspace;

  beforeEach(async () => {
    repoDir = await makeSourceRepo();
    outsideDir = await mkdtemp(join(tmpdir(), "ghostrail-fssym-out-"));
    backend = new LocalWorktreeBackend();
    workspace = await backend.provision({
      repoPath: repoDir,
      baseBranch: "main",
      branch: "work/fs-symlink",
    });
  });

  afterEach(async () => {
    await backend.teardown(workspace);
    await rm(repoDir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  });

  it("rejects '../escape' without writing outside the workspace", async () => {
    await expect(writeWorkspaceFile(backend, workspace, "../escape", "pwned")).rejects.toThrow(
      /must not contain '\.\.'/,
    );
  });

  it("rejects '/tmp/abs' without writing to the host path", async () => {
    const absTarget = join(outsideDir, "abs-target.txt");
    await expect(writeWorkspaceFile(backend, workspace, absTarget, "pwned")).rejects.toThrow(
      /must be relative/,
    );
    await expect(readFile(absTarget, "utf8")).rejects.toThrow();
  });

  it("rejects a symlinked target file and leaves the link target untouched", async () => {
    const victim = join(outsideDir, "victim.txt");
    await writeFile(victim, "original", "utf8");
    await mkdir(join(workspace.ref, ".ghostrail"), { recursive: true });
    await symlink(victim, join(workspace.ref, ".ghostrail", "prompt.md"));

    await expect(
      writeWorkspaceFile(backend, workspace, ".ghostrail/prompt.md", "overwritten"),
    ).rejects.toThrow(/writeWorkspaceFile\(\.ghostrail\/prompt\.md\) failed/);

    expect(await readFile(victim, "utf8")).toBe("original");
  });

  it("rejects a dangling symlink target file", async () => {
    const nonExistent = join(outsideDir, "dangling.txt");
    await mkdir(join(workspace.ref, ".ghostrail"), { recursive: true });
    await symlink(nonExistent, join(workspace.ref, ".ghostrail", "prompt.md"));

    await expect(
      writeWorkspaceFile(backend, workspace, ".ghostrail/prompt.md", "overwritten"),
    ).rejects.toThrow(/writeWorkspaceFile\(\.ghostrail\/prompt\.md\) failed/);

    await expect(readFile(nonExistent, "utf8")).rejects.toThrow();
  });

  it("rejects a symlinked parent directory and does not write through it", async () => {
    await symlink(outsideDir, join(workspace.ref, ".ghostrail"));

    await expect(
      writeWorkspaceFile(backend, workspace, ".ghostrail/prompt.md", "escaped"),
    ).rejects.toThrow(/writeWorkspaceFile\(\.ghostrail\/prompt\.md\) failed/);

    expect(await readdir(outsideDir)).toEqual([]);
  });

  it("rejects a nested symlinked parent directory", async () => {
    await mkdir(join(workspace.ref, ".ghostrail"), { recursive: true });
    await symlink(outsideDir, join(workspace.ref, ".ghostrail", "artifacts"));

    await expect(
      writeWorkspaceFile(backend, workspace, ".ghostrail/artifacts/note.md", "escaped"),
    ).rejects.toThrow(/writeWorkspaceFile\(\.ghostrail\/artifacts\/note\.md\) failed/);

    expect(await readdir(outsideDir)).toEqual([]);
  });

  it("writes normal '.ghostrail/prompt.md' files cleanly and atomically", async () => {
    await writeWorkspaceFile(backend, workspace, ".ghostrail/prompt.md", "hello prompt\n");
    const content = await readFile(join(workspace.ref, ".ghostrail", "prompt.md"), "utf8");
    expect(content).toBe("hello prompt\n");

    // Overwriting an existing regular file also succeeds and leaves no temp files.
    await writeWorkspaceFile(backend, workspace, ".ghostrail/prompt.md", "updated prompt\n");
    const updated = await readFile(join(workspace.ref, ".ghostrail", "prompt.md"), "utf8");
    expect(updated).toBe("updated prompt\n");
    expect(await readdir(join(workspace.ref, ".ghostrail"))).toEqual(["prompt.md"]);
  });
});

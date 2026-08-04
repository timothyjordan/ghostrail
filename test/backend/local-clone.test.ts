import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";

/** Build a throwaway git repo on `main` with a committed MARKER.txt = "hello". */
async function makeSourceRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-clonesrc-"));
  const steps: string[][] = [
    ["git", "-C", dir, "init", "-q", "-b", "main"],
    ["git", "-C", dir, "config", "user.email", "test@ghostrail.dev"],
    ["git", "-C", dir, "config", "user.name", "Ghostrail Test"],
    ["sh", "-c", `printf 'hello' > ${JSON.stringify(join(dir, "MARKER.txt"))}`],
    ["git", "-C", dir, "add", "-A"],
    ["git", "-C", dir, "commit", "-q", "-m", "init"],
  ];
  for (const step of steps) {
    const r = await spawnCollect(step);
    if (r.exitCode !== 0) throw new Error(`source repo setup failed: ${r.stderr.trim()}`);
  }
  return dir;
}

const sh = (script: string): string[] => ["sh", "-c", script];

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/**
 * The clone-from-remote provision path (`clone: true`): the backend must produce
 * a fully independent full clone of the source, on the requested branch, that
 * carries the source's content. Because it is a clone and not a worktree, the
 * source repo must register no worktree, and teardown must remove the clone
 * without disturbing the source.
 */
describe("local-worktree clone-mode provision", () => {
  let source: string;
  let backend: LocalWorktreeBackend;

  beforeEach(async () => {
    source = await makeSourceRepo();
    backend = new LocalWorktreeBackend();
  });

  afterEach(async () => {
    await rm(source, { recursive: true, force: true });
  });

  it("clones a fresh working copy on a new branch carrying the source content", async () => {
    const ws = await backend.provision({
      repoPath: source,
      baseBranch: "main",
      branch: "work/clone",
      clone: true,
    });
    try {
      expect(ws.branch).toBe("work/clone");
      expect(ws.ref).not.toBe(source);

      const marker = await backend.exec(ws, sh("cat MARKER.txt"));
      expect(marker.stdout).toContain("hello");

      const branch = await backend.exec(ws, sh("git rev-parse --abbrev-ref HEAD"));
      expect(branch.stdout.trim()).toBe("work/clone");
    } finally {
      await backend.teardown(ws);
    }
  });

  it("registers no worktree on the source and removes the clone on teardown", async () => {
    const ws = await backend.provision({
      repoPath: source,
      baseBranch: "main",
      branch: "work/gone",
      clone: true,
    });
    expect(await exists(ws.ref)).toBe(true);

    const worktrees = await spawnCollect(["git", "-C", source, "worktree", "list"]);
    // The source keeps only its own working tree; the clone is not linked to it.
    expect(worktrees.stdout).not.toContain(ws.ref);

    await backend.teardown(ws);
    expect(await exists(ws.ref)).toBe(false);
    // The source repo and its content survive teardown untouched.
    expect(await exists(join(source, "MARKER.txt"))).toBe(true);
  });

  it("attaches to an existing branch when mode is attach", async () => {
    // Create a branch with distinct content in the source for the clone to check out.
    await spawnCollect(["git", "-C", source, "checkout", "-q", "-b", "feature/x"]);
    await spawnCollect(sh(`printf 'patched' > ${JSON.stringify(join(source, "MARKER.txt"))}`));
    await spawnCollect(["git", "-C", source, "commit", "-aqm", "patch"]);
    await spawnCollect(["git", "-C", source, "checkout", "-q", "main"]);

    const ws = await backend.provision({
      repoPath: source,
      baseBranch: "main",
      branch: "feature/x",
      clone: true,
      mode: "attach",
    });
    try {
      expect(ws.branch).toBe("feature/x");
      const marker = await backend.exec(ws, sh("cat MARKER.txt"));
      expect(marker.stdout).toContain("patched");
    } finally {
      await backend.teardown(ws);
    }
  });
});

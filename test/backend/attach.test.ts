import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeWorkspaceFile } from "../../src/backend/fs.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import { makeTestRepo } from "../support/repo.js";

describe("local-worktree attach mode + writeWorkspaceFile", () => {
  let repoPath: string;
  const backend = new LocalWorktreeBackend();

  beforeAll(async () => {
    repoPath = await makeTestRepo();
    // An existing branch to attach to (as a PR's head branch would be).
    await spawnCollect(["git", "-C", repoPath, "branch", "feature/existing", "main"]);
  }, 15_000);

  afterAll(async () => {
    if (repoPath) await rm(repoPath, { recursive: true, force: true });
  });

  it("attaches to an existing branch and carries its content", async () => {
    const ws = await backend.provision({
      repoPath,
      baseBranch: "main",
      branch: "feature/existing",
      mode: "attach",
    });
    try {
      expect(ws.branch).toBe("feature/existing");
      const marker = await backend.exec(ws, ["cat", "MARKER.txt"]);
      expect(marker.stdout).toContain("hello");
    } finally {
      await backend.teardown(ws);
    }
  });

  it("writes shell-unsafe content into the workspace intact", async () => {
    const ws = await backend.provision({
      repoPath,
      baseBranch: "main",
      branch: "fix/write-test",
    });
    try {
      const content = "line one\n'single' and \"double\" quotes $VAR `cmd`\nline three\n";
      await writeWorkspaceFile(backend, ws, "nested/dir/notes.md", content);
      const read = await backend.exec(ws, ["cat", "nested/dir/notes.md"]);
      expect(read.exitCode).toBe(0);
      expect(read.stdout).toBe(content);
    } finally {
      await backend.teardown(ws);
    }
  });
});

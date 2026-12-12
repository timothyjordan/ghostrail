import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeWorkspaceFile } from "../../src/backend/fs.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { Workspace } from "../../src/backend/types.js";
import type { GitHost, PrSpec } from "../../src/publish/index.js";
import { GHOSTRAIL_MARKER, GitHubPublisher } from "../../src/publish/index.js";

async function run(command: string[]): Promise<void> {
  const result = await spawnCollect(command);
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")}: ${result.stderr.trim()}`);
}

describe("GitHubPublisher", () => {
  let bare: string;
  let work: string;
  const backend = new LocalWorktreeBackend();
  let workspace: Workspace;

  beforeAll(async () => {
    bare = await mkdtemp(join(tmpdir(), "ghostrail-bare-"));
    work = await mkdtemp(join(tmpdir(), "ghostrail-work-"));
    await run(["git", "init", "-q", "--bare", "-b", "main", bare]);
    await run(["git", "clone", "-q", bare, work]);
    await run(["git", "-C", work, "config", "user.email", "test@ghostrail.dev"]);
    await run(["git", "-C", work, "config", "user.name", "Ghostrail Test"]);
    await run(["sh", "-c", `printf 'base' > ${JSON.stringify(join(work, "BASE.txt"))}`]);
    await run(["git", "-C", work, "add", "-A"]);
    await run(["git", "-C", work, "commit", "-q", "-m", "init"]);
    await run(["git", "-C", work, "push", "-q", "origin", "main"]);

    workspace = await backend.provision({
      repoPath: work,
      baseBranch: "main",
      branch: "fix/tj-1-x",
    });
  }, 20_000);

  afterAll(async () => {
    await backend.teardown(workspace);
    await rm(bare, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  });

  it("commits the agent's changes, pushes the branch, and opens a PR (never merges)", async () => {
    // The agent wrote a file into the workspace.
    await writeWorkspaceFile(backend, workspace, "CHANGE.txt", "the fix");

    let captured: PrSpec | undefined;
    const host: GitHost = {
      openPr: vi.fn(async (spec: PrSpec) => {
        captured = spec;
        return { number: 7, url: "https://github.com/o/r/pull/7" };
      }),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, { baseBranch: "main" });
    const pr = await publisher.openPullRequest(
      { id: "TJ-1", title: "Fix the bug", url: "http://tracker/TJ-1" },
      workspace,
      "Fixed it.",
    );

    expect(pr).toEqual({ number: 7, url: "https://github.com/o/r/pull/7" });
    // The PR was opened against the right branches, labeled, with the marker in the body.
    expect(captured?.baseBranch).toBe("main");
    expect(captured?.headBranch).toBe("fix/tj-1-x");
    expect(captured?.labels).toEqual(["ghostrail"]);
    expect(captured?.body).toContain(GHOSTRAIL_MARKER);
    expect(captured?.body).toContain("Fixed it.");

    // The branch was actually pushed to the remote.
    const onRemote = await spawnCollect(["git", "-C", bare, "rev-parse", "--verify", "fix/tj-1-x"]);
    expect(onRemote.exitCode).toBe(0);

    // The commit carries the agent's file.
    const show = await spawnCollect(["git", "-C", bare, "show", "fix/tj-1-x:CHANGE.txt"]);
    expect(show.stdout).toContain("the fix");
  }, 20_000);

  it("forwards repoSlug to prBody so GitHub issues emit same-repo and cross-repo closing keywords", async () => {
    await writeWorkspaceFile(backend, workspace, "GH_FIX.txt", "second fix");

    const capturedBodies: string[] = [];
    const host: GitHost = {
      openPr: vi.fn(async (spec: PrSpec) => {
        capturedBodies.push(spec.body);
        return { number: 8, url: "https://github.com/o/r/pull/8" };
      }),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      repoSlug: "o/r",
    });
    await publisher.openPullRequest(
      { id: "GH-42", title: "Fix issue", url: "https://github.com/o/r/issues/42" },
      workspace,
      "Fixed GitHub issue.",
    );

    expect(capturedBodies[0]).toContain("Closes #42");

    await writeWorkspaceFile(backend, workspace, "GH_FIX_2.txt", "third fix");
    await publisher.openPullRequest(
      { id: "GH-99", title: "Fix cross-repo", url: "https://github.com/org/issues/issues/99" },
      workspace,
      "Fixed cross-repo issue.",
    );

    expect(capturedBodies[1]).toContain("Closes org/issues#99");
  }, 20_000);
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createBranch,
  fetchBranchArgs,
  fetchBranchExecOptions,
  setOriginArgs,
} from "../../src/backend/attach.js";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "../../src/backend/git-credentials.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";

async function git(args: readonly string[]): Promise<string> {
  const result = await spawnCollect(["git", ...args]);
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout.trim();
}

/**
 * Create a bare remote repo, a local checkout frozen at commit v1, and advance
 * the remote's `main` to commit v2 from a separate clone. This reproduces the
 * TJ-1703 field state: `localCheckout`'s `main` and `origin/main` both sit at
 * v1 while `remote` has moved ahead to v2.
 */
async function makeStaleCheckoutFixture(): Promise<{
  root: string;
  remote: string;
  localCheckout: string;
  v1Sha: string;
  v2Sha: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "ghostrail-tj1703-"));
  const remote = join(root, "remote.git");
  const localCheckout = join(root, "local");
  const updater = join(root, "updater");

  await git(["init", "--bare", "-q", "-b", "main", remote]);

  await git(["clone", "-q", remote, localCheckout]);
  await git(["-C", localCheckout, "config", "user.email", "test@ghostrail.dev"]);
  await git(["-C", localCheckout, "config", "user.name", "Ghostrail Test"]);
  await writeFile(join(localCheckout, "MARKER.txt"), "v1\n");
  await git(["-C", localCheckout, "add", "-A"]);
  await git(["-C", localCheckout, "commit", "-q", "-m", "v1"]);
  await git(["-C", localCheckout, "push", "-q", "-u", "origin", "main"]);
  const v1Sha = await git(["-C", localCheckout, "rev-parse", "HEAD"]);

  // Advance the remote from an independent clone so `localCheckout` stays stale.
  await git(["clone", "-q", remote, updater]);
  await git(["-C", updater, "config", "user.email", "test@ghostrail.dev"]);
  await git(["-C", updater, "config", "user.name", "Ghostrail Test"]);
  await writeFile(join(updater, "MARKER.txt"), "v2\n");
  await git(["-C", updater, "add", "-A"]);
  await git(["-C", updater, "commit", "-q", "-m", "v2"]);
  await git(["-C", updater, "push", "-q", "origin", "main"]);
  const v2Sha = await git(["-C", updater, "rev-parse", "HEAD"]);

  return { root, remote, localCheckout, v1Sha, v2Sha };
}

describe("TJ-1703 fetch credential and exec option builders", () => {
  it("places inline GitHub HTTPS credential helper before -C without embedding the token", () => {
    const credArgs = cloneCredentialArgs("https://github.com/owner/private-repo.git", true);
    const args = fetchBranchArgs("/clone", "main", credArgs);

    expect(args[0]).toBe("git");
    expect(args[1]).toBe("-c");
    expect(args[2]).toContain("credential.https://github.com.helper=");
    expect(args[2]).toContain(`$${CLONE_TOKEN_ENV}`);
    expect(args.slice(3)).toEqual(["-C", "/clone", "fetch", "--quiet", "--", "origin", "main"]);
  });

  it("disables terminal prompts and passes the token only via environment", () => {
    const withToken = fetchBranchExecOptions("ghp_secret_value");
    expect(withToken.env).toEqual({
      GIT_TERMINAL_PROMPT: "0",
      [CLONE_TOKEN_ENV]: "ghp_secret_value",
    });

    const withoutToken = fetchBranchExecOptions(undefined);
    expect(withoutToken.env).toEqual({
      GIT_TERMINAL_PROMPT: "0",
    });
  });
});

describe("TJ-1703 create mode fetches the remote base branch", () => {
  let root: string;
  let remote: string;
  let localCheckout: string;
  let v1Sha: string;
  let v2Sha: string;

  beforeEach(async () => {
    const fixture = await makeStaleCheckoutFixture();
    root = fixture.root;
    remote = fixture.remote;
    localCheckout = fixture.localCheckout;
    v1Sha = fixture.v1Sha;
    v2Sha = fixture.v2Sha;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("createBranch fetches baseBranch from repointed origin so a fresh clone branches from remote tip", async () => {
    // Reproduces ContainerBackend.provision's clone -> repoint origin -> createBranch sequence.
    const hostClone = join(root, "host-clone");
    await git(["clone", "--quiet", localCheckout, hostClone]);
    const repoint = await spawnCollect(setOriginArgs(hostClone, remote));
    expect(repoint.exitCode).toBe(0);

    const warnings: string[] = [];
    const result = await createBranch(hostClone, "fix/tj-1703", "main", {
      fetchFromOrigin: true,
      originUrl: remote,
      onWarn: (msg) => warnings.push(msg),
    });

    expect(result.exitCode).toBe(0);
    expect(warnings).toEqual([]);
    expect(await git(["-C", hostClone, "rev-parse", "HEAD"])).toBe(v2Sha);
    expect(await git(["-C", hostClone, "rev-parse", "--abbrev-ref", "HEAD"])).toBe("fix/tj-1703");
    expect(await git(["-C", hostClone, "remote", "get-url", "origin"])).toBe(remote);
  });

  it("createBranch warns and falls back to local base when origin is unreachable", async () => {
    const hostClone = join(root, "host-clone-offline");
    await git(["clone", "--quiet", localCheckout, hostClone]);
    const deadRemote = join(root, "does-not-exist.git");
    await spawnCollect(setOriginArgs(hostClone, deadRemote));

    const warnings: string[] = [];
    const result = await createBranch(hostClone, "fix/offline", "main", {
      fetchFromOrigin: true,
      originUrl: deadRemote,
      onWarn: (msg) => warnings.push(msg),
    });

    expect(result.exitCode).toBe(0);
    expect(await git(["-C", hostClone, "rev-parse", "HEAD"])).toBe(v1Sha);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('base branch "main"');
    expect(warnings[0]).toContain("origin");
    expect(warnings[0]).toContain('local "main"');
  });

  it("LocalWorktreeBackend worktree mode branches from current remote base without mutating local main", async () => {
    const warnings: string[] = [];
    const backend = new LocalWorktreeBackend({ onWarn: (msg) => warnings.push(msg) });

    const ws = await backend.provision({
      repoPath: localCheckout,
      baseBranch: "main",
      branch: "fix/wt-fresh",
    });
    try {
      expect(warnings).toEqual([]);
      expect(await git(["-C", ws.ref, "rev-parse", "HEAD"])).toBe(v2Sha);
      expect(await git(["-C", ws.ref, "rev-parse", "--abbrev-ref", "HEAD"])).toBe("fix/wt-fresh");
      // The developer's checkout itself stays untouched at v1.
      expect(await git(["-C", localCheckout, "rev-parse", "main"])).toBe(v1Sha);
    } finally {
      await backend.teardown(ws);
    }
  });

  it("LocalWorktreeBackend clone mode with a local checkout repoints origin and branches from current remote base", async () => {
    const warnings: string[] = [];
    const backend = new LocalWorktreeBackend({ onWarn: (msg) => warnings.push(msg) });

    const ws = await backend.provision({
      repoPath: localCheckout,
      baseBranch: "main",
      branch: "fix/clone-fresh",
      clone: true,
    });
    try {
      expect(warnings).toEqual([]);
      expect(await git(["-C", ws.ref, "rev-parse", "HEAD"])).toBe(v2Sha);
      expect(await git(["-C", ws.ref, "remote", "get-url", "origin"])).toBe(remote);
    } finally {
      await backend.teardown(ws);
    }
  });

  it("LocalWorktreeBackend worktree mode warns and falls back to local base when origin is unreachable", async () => {
    const deadRemote = join(root, "unreachable.git");
    await git(["-C", localCheckout, "remote", "set-url", "origin", deadRemote]);

    const warnings: string[] = [];
    const backend = new LocalWorktreeBackend({ onWarn: (msg) => warnings.push(msg) });

    const ws = await backend.provision({
      repoPath: localCheckout,
      baseBranch: "main",
      branch: "fix/wt-offline",
    });
    try {
      expect(await git(["-C", ws.ref, "rev-parse", "HEAD"])).toBe(v1Sha);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('base branch "main"');
      expect(warnings[0]).toContain("origin");
      expect(warnings[0]).toContain('local "main"');
    } finally {
      await backend.teardown(ws);
    }
  });

  it("LocalWorktreeBackend clone mode with a remote URL is unaffected and emits no warnings", async () => {
    const warnings: string[] = [];
    const backend = new LocalWorktreeBackend({ onWarn: (msg) => warnings.push(msg) });
    const remoteUrl = `file://${remote}`;

    const ws = await backend.provision({
      repoPath: remoteUrl,
      baseBranch: "main",
      branch: "fix/from-url",
      clone: true,
    });
    try {
      expect(warnings).toEqual([]);
      expect(await git(["-C", ws.ref, "rev-parse", "HEAD"])).toBe(v2Sha);
      expect(await git(["-C", ws.ref, "remote", "get-url", "origin"])).toBe(remoteUrl);
    } finally {
      await backend.teardown(ws);
    }
  });

  it("LocalWorktreeBackend emits no warnings when the local repo has no origin remote", async () => {
    await git(["-C", localCheckout, "remote", "remove", "origin"]);
    const warnings: string[] = [];
    const backend = new LocalWorktreeBackend({ onWarn: (msg) => warnings.push(msg) });

    const ws = await backend.provision({
      repoPath: localCheckout,
      baseBranch: "main",
      branch: "fix/no-origin",
    });
    try {
      expect(warnings).toEqual([]);
      expect(await git(["-C", ws.ref, "rev-parse", "HEAD"])).toBe(v1Sha);
    } finally {
      await backend.teardown(ws);
    }
  });
});

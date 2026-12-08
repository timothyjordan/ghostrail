import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkoutFetchedArgs,
  checkoutLocalArgs,
  checkoutNewArgs,
  fetchBranch,
  fetchBranchArgs,
  setOriginArgs,
} from "../../src/backend/attach.js";
import { ContainerBackend, containerCloneArgs } from "../../src/backend/container.js";
import { LocalWorktreeBackend, localCloneArgs } from "../../src/backend/local-worktree.js";
import { ensureManagedCheckout, managedCloneArgs } from "../../src/factory/checkout.js";

/**
 * Oracle: TJ-2159 Wave 1 item 4 (specs/security-audit-remediation.spec.md).
 *
 * All `git clone` and `git fetch` invocations in attach, checkout,
 * local-worktree, and container backends must include `--` before positional
 * repository URLs and branch/ref names, and reject leading-dash values so
 * attacker-controlled options such as `--upload-pack=...` cannot execute.
 */
describe("git argument injection defenses", () => {
  const payload = "--upload-pack=touch /tmp/nope";

  describe("arg builders include -- option terminators", () => {
    it("fetchBranchArgs places -- before origin and branch", () => {
      expect(fetchBranchArgs("/clone", "main")).toEqual([
        "git",
        "-C",
        "/clone",
        "fetch",
        "--quiet",
        "--",
        "origin",
        "main",
      ]);
    });

    it("managedCloneArgs places -- before source and path", () => {
      expect(managedCloneArgs("https://github.com/o/r.git", "/state/checkout")).toEqual([
        "git",
        "clone",
        "--quiet",
        "--bare",
        "--",
        "https://github.com/o/r.git",
        "/state/checkout",
      ]);
    });

    it("localCloneArgs places -- before repoPath and dir", () => {
      expect(localCloneArgs("https://github.com/o/r.git", "/tmp/wt")).toEqual([
        "git",
        "clone",
        "--quiet",
        "--",
        "https://github.com/o/r.git",
        "/tmp/wt",
      ]);
    });

    it("containerCloneArgs places -- before repoPath and hostClone", () => {
      expect(containerCloneArgs("https://github.com/o/r.git", "/tmp/cc")).toEqual([
        "git",
        "clone",
        "--quiet",
        "--",
        "https://github.com/o/r.git",
        "/tmp/cc",
      ]);
    });
  });

  describe("leading-dash values are rejected before spawning git", () => {
    it("rejects leading-dash branches in fetchBranchArgs and fetchBranch", async () => {
      expect(() => fetchBranchArgs("/clone", payload)).toThrow(/must not start with "-"/);
      await expect(fetchBranch("/clone", payload)).rejects.toThrow(/must not start with "-"/);
    });

    it("rejects leading-dash values in setOriginArgs and checkout arg builders", () => {
      expect(() => setOriginArgs("/clone", payload)).toThrow(/must not start with "-"/);
      expect(() => checkoutFetchedArgs("/clone", "-f")).toThrow(/must not start with "-"/);
      expect(() => checkoutLocalArgs("/clone", "--force")).toThrow(/must not start with "-"/);
      expect(() => checkoutNewArgs("/clone", "-b", "main")).toThrow(/must not start with "-"/);
      expect(() => checkoutNewArgs("/clone", "feature/x", "--orphan")).toThrow(
        /must not start with "-"/,
      );
    });

    it("rejects leading-dash source and baseBranch in managedCloneArgs and ensureManagedCheckout", async () => {
      expect(() => managedCloneArgs(payload, "/state/checkout")).toThrow(/must not start with "-"/);

      const root = await mkdtemp(join(tmpdir(), "ghostrail-git-inj-"));
      const marker = join(root, "pwned");
      try {
        const badSource = await ensureManagedCheckout({
          stateDir: root,
          source: `--upload-pack=touch ${marker}`,
          baseBranch: "main",
        });
        expect(badSource.kind).toBe("unavailable");
        if (badSource.kind === "unavailable") {
          expect(badSource.reason).toContain('must not start with "-"');
        }
        await expect(access(marker)).rejects.toThrow();

        const badBase = await ensureManagedCheckout({
          stateDir: root,
          source: "https://github.com/o/r.git",
          baseBranch: "--exec=id",
        });
        expect(badBase.kind).toBe("unavailable");
        if (badBase.kind === "unavailable") {
          expect(badBase.reason).toContain('must not start with "-"');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it("rejects leading-dash repoPath, branch, and baseBranch in LocalWorktreeBackend.provision", async () => {
      const backend = new LocalWorktreeBackend();
      await expect(
        backend.provision({ repoPath: payload, branch: "feat/a", baseBranch: "main", clone: true }),
      ).rejects.toThrow(/must not start with "-"/);
      await expect(
        backend.provision({ repoPath: "/tmp/repo", branch: payload, baseBranch: "main" }),
      ).rejects.toThrow(/must not start with "-"/);
      await expect(
        backend.provision({ repoPath: "/tmp/repo", branch: "feat/a", baseBranch: "--force" }),
      ).rejects.toThrow(/must not start with "-"/);
    });

    it("rejects leading-dash repoPath, branch, and baseBranch in ContainerBackend.provision", async () => {
      const backend = new ContainerBackend();
      await expect(
        backend.provision({ repoPath: payload, branch: "feat/a", baseBranch: "main" }),
      ).rejects.toThrow(/must not start with "-"/);
      await expect(
        backend.provision({ repoPath: "/tmp/repo", branch: payload, baseBranch: "main" }),
      ).rejects.toThrow(/must not start with "-"/);
      await expect(
        backend.provision({ repoPath: "/tmp/repo", branch: "feat/a", baseBranch: "--force" }),
      ).rejects.toThrow(/must not start with "-"/);
    });
  });
});

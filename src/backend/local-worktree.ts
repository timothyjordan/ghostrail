import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "./git-credentials.js";
import { spawnCollect } from "./proc.js";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  Workspace,
} from "./types.js";

const KIND = "local-worktree";

/**
 * The zero-infrastructure default backend: a git worktree in the current
 * environment. Fastest and least isolated, best for a trusted solo repo. Each
 * provision adds a worktree on a fresh branch off the base; teardown removes it.
 */
export class LocalWorktreeBackend implements Backend {
  readonly kind = KIND;
  /** repoPath per workspace id, needed to remove the worktree at teardown. */
  private readonly repoByWorkspace = new Map<string, string>();

  async provision(spec: ProvisionSpec): Promise<Workspace> {
    const id = randomUUID();
    const dir = join(tmpdir(), "ghostrail-wt", id);
    await mkdir(join(tmpdir(), "ghostrail-wt"), { recursive: true });

    if (spec.clone === true) {
      // A fresh full clone (repoPath may be a remote URL); teardown just deletes it.
      const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
      const credArgs = cloneCredentialArgs(spec.repoPath, token !== undefined);
      const cloneOpts = token === undefined ? {} : { env: { [CLONE_TOKEN_ENV]: token } };
      const clone = await spawnCollect(
        ["git", ...credArgs, "clone", "--quiet", spec.repoPath, dir],
        cloneOpts,
      );
      if (clone.exitCode !== 0) {
        throw new Error(
          `local-clone provision failed: ${clone.stderr.trim() || clone.stdout.trim()}`,
        );
      }
      const checkoutArgs =
        spec.mode === "attach"
          ? ["checkout", spec.branch]
          : ["checkout", "-B", spec.branch, spec.baseBranch];
      const checkout = await spawnCollect(["git", "-C", dir, ...checkoutArgs]);
      if (checkout.exitCode !== 0) {
        await rm(dir, { recursive: true, force: true });
        throw new Error(`local-clone checkout failed: ${checkout.stderr.trim()}`);
      }
      return {
        id,
        backend: KIND,
        ref: dir,
        branch: spec.branch,
        ...(spec.profileDir === undefined ? {} : { profilePath: spec.profileDir }),
      };
    }

    // "create" makes a new branch off the base; "attach" checks out an existing branch.
    const addArgs =
      spec.mode === "attach"
        ? ["worktree", "add", dir, spec.branch]
        : ["worktree", "add", "-b", spec.branch, dir, spec.baseBranch];
    const result = await spawnCollect(["git", "-C", spec.repoPath, ...addArgs]);
    if (result.exitCode !== 0) {
      throw new Error(
        `local-worktree provision failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }

    this.repoByWorkspace.set(id, spec.repoPath);
    // The agent runs on this host, so the profile is already reachable in place.
    return {
      id,
      backend: KIND,
      ref: dir,
      branch: spec.branch,
      ...(spec.profileDir === undefined ? {} : { profilePath: spec.profileDir }),
    };
  }

  exec(
    workspace: Workspace,
    command: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    return spawnCollect(command, this.execOptions(workspace, options));
  }

  stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    return spawnCollect(command, { ...this.execOptions(workspace, options), onLog });
  }

  async teardown(workspace: Workspace): Promise<void> {
    const repoPath = this.repoByWorkspace.get(workspace.id);
    if (repoPath !== undefined) {
      await spawnCollect(["git", "-C", repoPath, "worktree", "remove", "--force", workspace.ref]);
      await spawnCollect(["git", "-C", repoPath, "worktree", "prune"]);
      this.repoByWorkspace.delete(workspace.id);
    }
    await rm(workspace.ref, { recursive: true, force: true });
  }

  private execOptions(workspace: Workspace, options: ExecOptions): ExecOptions {
    const cwd = options.cwd !== undefined ? join(workspace.ref, options.cwd) : workspace.ref;
    return { ...options, cwd };
  }
}

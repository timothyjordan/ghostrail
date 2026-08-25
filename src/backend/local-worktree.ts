import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { attachToBranch, checkoutNewArgs } from "./attach.js";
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
 * The argv for `git worktree add`, after the `-C <repo>` that selects the
 * repository. Each value is its own element, so a directory or branch
 * containing a space survives: the command is spawned directly, never through
 * a shell.
 *
 * Create mode uses `-B`, not `-b`. A factory branch name is derived from the
 * item id, so every attempt at an item reuses it, and `-b` refuses a branch
 * that exists. Provisioning creates the branch before the agent runs, and
 * teardown removes the worktree without removing the branch, so one failed run
 * left a branch behind that wedged the item forever: every later tick claimed
 * it, failed here, and reset it, five minutes apart, never reaching the agent.
 *
 * Resetting it is safe, and for a stronger reason than the remote case
 * TJ-1522 handled. That one force-pushes over a stale remote branch only after
 * checking no PR is open; here nothing has been published at all, so the
 * leftover holds at most a commit nobody has seen. The clone path has always
 * done this, with `checkout -B`.
 *
 * `-B` does not make this reckless. Git still refuses a branch checked out in
 * another worktree, and that refusal is wanted: a concurrent run owns it. The
 * fix is for litter, not for contention.
 *
 * Attach mode is unchanged. It exists to check out a branch that already
 * exists, and `baseBranch` is ignored there by definition.
 */
export function worktreeAddArgs(
  dir: string,
  branch: string,
  baseBranch: string,
  mode?: "create" | "attach",
): string[] {
  return mode === "attach"
    ? ["worktree", "add", dir, branch]
    : ["worktree", "add", "-B", branch, dir, baseBranch];
}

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
      // Attach fetches the branch rather than assuming a local ref survived the
      // clone; see ./attach.ts and TJ-1675.
      const checkout =
        spec.mode === "attach"
          ? await attachToBranch(dir, spec.branch)
          : await spawnCollect(checkoutNewArgs(dir, spec.branch, spec.baseBranch));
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

    const result = await spawnCollect([
      "git",
      "-C",
      spec.repoPath,
      ...worktreeAddArgs(dir, spec.branch, spec.baseBranch, spec.mode),
    ]);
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

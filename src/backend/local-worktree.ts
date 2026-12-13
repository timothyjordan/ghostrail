import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  assertNotGitOption,
  attachToBranch,
  createBranch,
  defaultWarn,
  originPushUrlArgs,
  originUrlArgs,
  resolveFetchedBase,
  resolveRemoteUrl,
  setOriginArgs,
} from "./attach.js";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "./git-credentials.js";
import { spawnCollect } from "./proc.js";
import { pushFromBundle, resolveThinBundleBase } from "./push-bundle.js";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  PushBranchOptions,
  Workspace,
} from "./types.js";

const KIND = "local-worktree";

/** Build `git clone` argv with `--` terminator before positional arguments. */
export function localCloneArgs(
  repoPath: string,
  dir: string,
  credArgs: readonly string[] = [],
): string[] {
  assertNotGitOption("repository path", repoPath);
  return ["git", ...credArgs, "clone", "--quiet", "--", repoPath, dir];
}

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

export interface LocalWorktreeBackendOptions {
  /** Source of auth tokens (GH_TOKEN / GITHUB_TOKEN); defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** Called when fetching the base branch from origin fails and provisioning falls back to the local base. */
  onWarn?: (message: string) => void;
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
  /** Owner-only mkdtemp parent dir per workspace id, removed at teardown. */
  private readonly parentDirByWorkspace = new Map<string, string>();
  /** Trusted `origin` URL captured at provision time per workspace id. */
  private readonly originUrlByWorkspace = new Map<string, string>();
  /** Provisioned `HEAD` SHA per workspace id, used to build thin push bundles. */
  private readonly baseShaByWorkspace = new Map<string, string>();
  /** Local source repo `objects` directory per workspace id for thin bundle alternates. */
  private readonly objectsDirByWorkspace = new Map<string, string>();
  private readonly env: Record<string, string | undefined>;
  private readonly onWarn: (message: string) => void;

  constructor(options: LocalWorktreeBackendOptions = {}) {
    this.env = options.env ?? process.env;
    this.onWarn = options.onWarn ?? defaultWarn;
  }

  async provision(spec: ProvisionSpec): Promise<Workspace> {
    assertNotGitOption("repository path", spec.repoPath);
    assertNotGitOption("branch", spec.branch);
    assertNotGitOption("base branch", spec.baseBranch);

    const id = randomUUID();
    const parentDir = await mkdtemp(join(tmpdir(), "ghostrail-wt-"));
    const dir = join(parentDir, id);
    const token = this.env.GH_TOKEN ?? this.env.GITHUB_TOKEN;

    if (spec.clone === true) {
      // A fresh full clone (repoPath may be a remote URL); teardown just deletes it.
      const credArgs = cloneCredentialArgs(spec.repoPath, token !== undefined);
      const cloneOpts = token === undefined ? {} : { env: { [CLONE_TOKEN_ENV]: token } };
      const clone = await spawnCollect(localCloneArgs(spec.repoPath, dir, credArgs), cloneOpts);
      if (clone.exitCode !== 0) {
        await rm(parentDir, { recursive: true, force: true });
        throw new Error(
          `local-clone provision failed: ${clone.stderr.trim() || clone.stdout.trim()}`,
        );
      }

      // Repoint `origin` when `repoPath` is a local checkout with its own
      // origin, matching ContainerBackend, so create mode fetches from the real
      // remote and publish pushes to it (TJ-1703).
      const sourceOrigin = await spawnCollect(originUrlArgs(spec.repoPath));
      const originUrl =
        sourceOrigin.exitCode === 0
          ? resolveRemoteUrl(sourceOrigin.stdout.trim(), spec.repoPath)
          : "";
      const repointed = originUrl !== "" && originUrl !== spec.repoPath;
      if (repointed) {
        const setUrl = await spawnCollect(setOriginArgs(dir, originUrl));
        if (setUrl.exitCode !== 0) {
          await rm(parentDir, { recursive: true, force: true });
          throw new Error(`local-clone remote set-url origin failed: ${setUrl.stderr.trim()}`);
        }
      }

      // Attach fetches the branch rather than assuming a local ref survived the
      // clone (TJ-1675); create fetches the base branch when origin was
      // repointed from a local checkout (TJ-1703).
      const effectiveOrigin = repointed
        ? originUrl
        : resolveRemoteUrl(spec.repoPath, process.cwd());
      const checkout =
        spec.mode === "attach"
          ? await attachToBranch(dir, spec.branch, { originUrl: effectiveOrigin, token })
          : await createBranch(dir, spec.branch, spec.baseBranch, {
              fetchFromOrigin: repointed,
              originUrl: effectiveOrigin,
              token,
              onWarn: this.onWarn,
            });
      if (checkout.exitCode !== 0) {
        await rm(parentDir, { recursive: true, force: true });
        throw new Error(`local-clone checkout failed: ${checkout.stderr.trim()}`);
      }
      const sourcePushOrigin = await spawnCollect(originPushUrlArgs(spec.repoPath));
      const pushOriginUrl =
        sourcePushOrigin.exitCode === 0
          ? resolveRemoteUrl(sourcePushOrigin.stdout.trim(), spec.repoPath)
          : "";
      const effectivePushOrigin =
        repointed && pushOriginUrl !== "" && pushOriginUrl !== spec.repoPath
          ? pushOriginUrl
          : effectiveOrigin;
      this.parentDirByWorkspace.set(id, parentDir);
      this.originUrlByWorkspace.set(id, effectivePushOrigin);
      const thinBase = await resolveThinBundleBase(dir, spec.repoPath);
      if (thinBase !== undefined) {
        this.baseShaByWorkspace.set(id, thinBase.baseSha);
        this.objectsDirByWorkspace.set(id, thinBase.objectsDir);
      }
      return {
        id,
        backend: KIND,
        ref: dir,
        branch: spec.branch,
        ...(spec.profileDir === undefined ? {} : { profilePath: spec.profileDir }),
      };
    }

    // Fetch `baseBranch` from `origin` into `FETCH_HEAD` before creating the
    // worktree so a stale local checkout still branches from the current remote
    // tip without mutating the checkout's own local branch or working tree
    // (TJ-1703). If there is no `origin` remote, branch directly from local.
    let baseRef = spec.baseBranch;
    const sourceOrigin = await spawnCollect(originUrlArgs(spec.repoPath));
    const originUrl =
      sourceOrigin.exitCode === 0
        ? resolveRemoteUrl(sourceOrigin.stdout.trim(), spec.repoPath)
        : "";
    const sourcePushOrigin = await spawnCollect(originPushUrlArgs(spec.repoPath));
    const pushOriginUrl =
      sourcePushOrigin.exitCode === 0
        ? resolveRemoteUrl(sourcePushOrigin.stdout.trim(), spec.repoPath)
        : originUrl;
    if (spec.mode !== "attach" && originUrl !== "") {
      baseRef = await resolveFetchedBase(spec.repoPath, spec.baseBranch, {
        originUrl,
        token,
        onWarn: this.onWarn,
      });
    }

    const result = await spawnCollect([
      "git",
      "-C",
      spec.repoPath,
      ...worktreeAddArgs(dir, spec.branch, baseRef, spec.mode),
    ]);
    if (result.exitCode !== 0) {
      await rm(parentDir, { recursive: true, force: true });
      throw new Error(
        `local-worktree provision failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }

    this.repoByWorkspace.set(id, spec.repoPath);
    this.parentDirByWorkspace.set(id, parentDir);
    if (pushOriginUrl !== "") {
      this.originUrlByWorkspace.set(id, pushOriginUrl);
    }
    const thinBase = await resolveThinBundleBase(dir, spec.repoPath);
    if (thinBase !== undefined) {
      this.baseShaByWorkspace.set(id, thinBase.baseSha);
      this.objectsDirByWorkspace.set(id, thinBase.objectsDir);
    }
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

  async pushBranch(workspace: Workspace, options: PushBranchOptions): Promise<ExecResult> {
    assertNotGitOption("branch", options.branch);
    const originUrl = this.originUrlByWorkspace.get(workspace.id);
    if (originUrl === undefined || originUrl === "") {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `No trusted origin URL recorded for workspace ${workspace.id}`,
        durationMs: 0,
        timedOut: false,
      };
    }

    const repoPath = this.repoByWorkspace.get(workspace.id);
    if (repoPath !== undefined) {
      // Worktree mode: refs are shared with the operator's own repo at
      // `repoPath`. Push directly from `repoPath` with hooks disabled so
      // repo-local config (such as `core.sshCommand` or per-repo credentials)
      // and `includeIf "gitdir:..."` sections keep working, while clearing
      // `credential.helper` whenever an inline GitHub token helper applies.
      assertNotGitOption("remote URL", originUrl);
      const token = this.env.GH_TOKEN || this.env.GITHUB_TOKEN || undefined;
      const credArgs = cloneCredentialArgs(originUrl, token !== undefined);
      const refspec = `refs/heads/${options.branch}:refs/heads/${options.branch}`;
      const pushEnv: Record<string, string> = {
        ...(this.env.HOME === undefined ? {} : { HOME: this.env.HOME }),
        ...(this.env.XDG_CONFIG_HOME === undefined
          ? {}
          : { XDG_CONFIG_HOME: this.env.XDG_CONFIG_HOME }),
        ...(this.env.GIT_CONFIG_GLOBAL === undefined
          ? {}
          : { GIT_CONFIG_GLOBAL: this.env.GIT_CONFIG_GLOBAL }),
        ...(this.env.GIT_CONFIG_SYSTEM === undefined
          ? {}
          : { GIT_CONFIG_SYSTEM: this.env.GIT_CONFIG_SYSTEM }),
        ...(this.env.GIT_CONFIG_NOSYSTEM === undefined
          ? {}
          : { GIT_CONFIG_NOSYSTEM: this.env.GIT_CONFIG_NOSYSTEM }),
        ...(this.env.SSH_AUTH_SOCK === undefined ? {} : { SSH_AUTH_SOCK: this.env.SSH_AUTH_SOCK }),
        ...(this.env.SSH_AGENT_PID === undefined ? {} : { SSH_AGENT_PID: this.env.SSH_AGENT_PID }),
        ...(this.env.GIT_SSH === undefined ? {} : { GIT_SSH: this.env.GIT_SSH }),
        ...(this.env.GIT_SSH_COMMAND === undefined
          ? {}
          : { GIT_SSH_COMMAND: this.env.GIT_SSH_COMMAND }),
        GIT_TERMINAL_PROMPT: "0",
        ...(credArgs.length > 0 && token !== undefined ? { [CLONE_TOKEN_ENV]: token } : {}),
      };
      if (
        options.forceWithLease !== undefined &&
        !/^[0-9a-f]{7,40}$/i.test(options.forceWithLease)
      ) {
        throw new Error(`Invalid forceWithLease SHA: ${options.forceWithLease}`);
      }
      const forceArgs =
        options.forceWithLease !== undefined
          ? [`--force-with-lease=refs/heads/${options.branch}:${options.forceWithLease}`]
          : options.force === true
            ? ["--force"]
            : [];
      return await spawnCollect(
        [
          "git",
          "-C",
          repoPath,
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          ...(credArgs.length > 0 ? ["-c", "credential.helper="] : []),
          ...credArgs,
          "push",
          ...forceArgs,
          "--",
          originUrl,
          refspec,
        ],
        { env: pushEnv },
      );
    }

    const baseSha = this.baseShaByWorkspace.get(workspace.id);
    const objectsDir = this.objectsDirByWorkspace.get(workspace.id);
    const hostTempDir = await mkdtemp(join(tmpdir(), "ghostrail-wt-bundle-"));
    const bundlePath = join(hostTempDir, "push.bundle");
    const createBundle = (refs: readonly string[]): Promise<ExecResult> =>
      spawnCollect(
        [
          "git",
          "-C",
          workspace.ref,
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "credential.helper=",
          "bundle",
          "create",
          bundlePath,
          ...refs,
        ],
        {
          forwardEnv: false,
          env: {
            GH_TOKEN: "",
            GITHUB_TOKEN: "",
            [CLONE_TOKEN_ENV]: "",
            GIT_TERMINAL_PROMPT: "0",
          },
        },
      );

    try {
      const branchRef = `refs/heads/${options.branch}`;
      let usedThinBundle = false;
      if (baseSha !== undefined && objectsDir !== undefined) {
        const thin = await createBundle([branchRef, `^${baseSha}`]);
        if (thin.exitCode === 0) {
          usedThinBundle = true;
        }
      }
      if (!usedThinBundle) {
        const full = await createBundle([branchRef]);
        if (full.exitCode !== 0) return full;
      }

      return await pushFromBundle({
        bundlePath,
        originUrl,
        branch: options.branch,
        ...(options.force === undefined ? {} : { force: options.force }),
        ...(options.forceWithLease === undefined ? {} : { forceWithLease: options.forceWithLease }),
        env: this.env,
        preserveOperatorGitConfig: true,
        ...(usedThinBundle && objectsDir !== undefined ? { alternatesObjectsDir: objectsDir } : {}),
      });
    } finally {
      await rm(hostTempDir, { recursive: true, force: true });
    }
  }

  async teardown(workspace: Workspace): Promise<void> {
    this.originUrlByWorkspace.delete(workspace.id);
    this.baseShaByWorkspace.delete(workspace.id);
    this.objectsDirByWorkspace.delete(workspace.id);
    const repoPath = this.repoByWorkspace.get(workspace.id);
    if (repoPath !== undefined) {
      await spawnCollect(["git", "-C", repoPath, "worktree", "remove", "--force", workspace.ref]);
      await spawnCollect(["git", "-C", repoPath, "worktree", "prune"]);
      this.repoByWorkspace.delete(workspace.id);
    }
    await rm(workspace.ref, { recursive: true, force: true });
    const parentDir = this.parentDirByWorkspace.get(workspace.id);
    if (parentDir !== undefined) {
      this.parentDirByWorkspace.delete(workspace.id);
      await rm(parentDir, { recursive: true, force: true });
    }
  }

  private execOptions(workspace: Workspace, options: ExecOptions): ExecOptions {
    const cwd = options.cwd !== undefined ? join(workspace.ref, options.cwd) : workspace.ref;
    return { ...options, cwd };
  }
}

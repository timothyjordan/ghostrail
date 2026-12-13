import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { isReservedContainerEnvName } from "../config/load.js";
import type { BackendMount } from "../config/schema.js";
import {
  assertNotGitOption,
  attachToBranch,
  createBranch,
  defaultWarn,
  originPushUrlArgs,
  originUrlArgs,
  resolveRemoteUrl,
  setOriginArgs,
} from "./attach.js";
import {
  CONTAINER_GIT_IDENTITY,
  CONTAINER_PROFILE_DIR,
  CONTAINER_WORKDIR,
  DEFAULT_CONTAINER_IMAGE,
  dockerCpArgs,
  dockerExecArgs,
  dockerRmArgs,
  dockerRunArgs,
} from "./docker.js";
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

const KIND = "container";

/** Default timeout for fast container provisioning commands (docker exec, cp, rm, local git) (120s). */
export const DEFAULT_PROVISION_TIMEOUT_MS = 120_000;

/** Default timeout for network-heavy provisioning steps (docker run image pull, git clone) (10m). */
export const DEFAULT_NETWORK_PROVISION_TIMEOUT_MS = 600_000;

/** Non-interactive git subprocess options with a bounded timeout. */
export function containerCloneExecOptions(
  token?: string,
  timeoutMs: number = DEFAULT_NETWORK_PROVISION_TIMEOUT_MS,
): ExecOptions {
  return {
    timeoutMs,
    env: {
      GIT_TERMINAL_PROMPT: "0",
      ...(token === undefined ? {} : { [CLONE_TOKEN_ENV]: token }),
    },
  };
}

/** Build `git clone` argv with `--` terminator before positional arguments. */
export function containerCloneArgs(
  repoPath: string,
  hostClone: string,
  credArgs: readonly string[] = [],
): string[] {
  assertNotGitOption("repository path", repoPath);
  return ["git", ...credArgs, "clone", "--quiet", "--", repoPath, hostClone];
}

async function docker(
  args: readonly string[],
  timeoutMs: number = DEFAULT_PROVISION_TIMEOUT_MS,
): Promise<ExecResult> {
  return spawnCollect(["docker", ...args], { timeoutMs });
}

/**
 * The recommended default for a shared tool: a fresh, disposable container per
 * item, on its own branch, with a clean filesystem and nothing bleeding between
 * runs. The repo is cloned on the host onto the new branch and copied into the
 * container, so the image only needs a shell (not git); commands run via
 * `docker exec`. Teardown force-removes the container.
 */
export interface ContainerBackendOptions {
  /**
   * Environment variable names to forward from the host into every `docker exec`
   * (via `-e`), so secrets like ANTHROPIC_API_KEY / GH_TOKEN reach the agent and
   * gate inside the container. Only names, never values, are configured; values
   * are read from `env` at exec time.
   */
  forwardEnv?: readonly string[];
  /** Operator-configured host bind mounts passed to `docker run` (`-v <host>:<container>:ro`). */
  mounts?: readonly BackendMount[];
  /** Optional home directory override used when expanding `~/` in mount host paths. */
  homeDir?: string;
  /** Source of forwarded values; defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** Called when fetching the base branch from origin fails and provisioning falls back to the local base. */
  onWarn?: (message: string) => void;
  /** Timeout for fast container provisioning steps (default 120s). */
  provisionTimeoutMs?: number;
  /** Timeout for network-heavy and large-transfer steps like `docker run`, `git clone`, and repo/bundle `docker cp` (default 10m). */
  networkProvisionTimeoutMs?: number;
  /** Optional docker CLI runner override for unit testing timeout wiring without a Docker daemon. */
  dockerRunner?: (args: readonly string[], timeoutMs: number) => Promise<ExecResult>;
}

/**
 * Env var names that alter the host `docker` CLI's own behavior (contexts,
 * config lookup, binary resolution, daemon targeting) and therefore must
 * always be passed inline (`-e KEY=VALUE`) rather than via the host `docker`
 * child process environment.
 */
function isHostDockerEnvKey(key: string): boolean {
  return isReservedContainerEnvName(key);
}

export class ContainerBackend implements Backend {
  readonly kind = KIND;
  private readonly forwardEnv: readonly string[];
  private readonly mounts: readonly BackendMount[];
  private readonly homeDir?: string;
  private readonly env: Record<string, string | undefined>;
  private readonly onWarn: (message: string) => void;
  private readonly provisionTimeoutMs: number;
  private readonly networkProvisionTimeoutMs: number;
  private readonly runDocker: (args: readonly string[], timeoutMs: number) => Promise<ExecResult>;
  /** Trusted `origin` URL captured at provision time per workspace id. */
  private readonly originUrlByWorkspace = new Map<string, string>();
  /** Provisioned `HEAD` SHA per workspace id, used to build thin push bundles. */
  private readonly baseShaByWorkspace = new Map<string, string>();
  /** Local source repo `objects` directory per workspace id for thin bundle alternates. */
  private readonly objectsDirByWorkspace = new Map<string, string>();

  constructor(options: ContainerBackendOptions = {}) {
    this.forwardEnv = options.forwardEnv ?? [];
    this.mounts = options.mounts ?? [];
    if (options.homeDir !== undefined) this.homeDir = options.homeDir;
    this.env = options.env ?? process.env;
    this.onWarn = options.onWarn ?? defaultWarn;
    this.provisionTimeoutMs = options.provisionTimeoutMs ?? DEFAULT_PROVISION_TIMEOUT_MS;
    this.networkProvisionTimeoutMs =
      options.networkProvisionTimeoutMs ?? DEFAULT_NETWORK_PROVISION_TIMEOUT_MS;
    this.runDocker = options.dockerRunner ?? docker;
  }

  /** The forwarded keys that are actually set, optionally intersected with an allowlist. */
  private forwardedEnv(allowlist?: readonly string[] | false): Record<string, string> {
    if (allowlist === false) return {};
    const allowed = allowlist === undefined ? undefined : new Set(allowlist);
    const out: Record<string, string> = {};
    for (const key of this.forwardEnv) {
      if (allowed !== undefined && !allowed.has(key)) continue;
      const value = this.env[key];
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  /** Merge forwarded host env under the call's own env, respecting `options.forwardEnv`. */
  withForwardedEnv(options: ExecOptions = {}): ExecOptions {
    const forwarded = this.forwardedEnv(options.forwardEnv);
    if (Object.keys(forwarded).length === 0) return options;
    return { ...options, env: { ...forwarded, ...options.env } };
  }

  /**
   * Partition container env vars into:
   * - `inlineEnv`: passed via `-e KEY=VALUE` in `docker exec` argv so non-secret
   *   caller overrides (like `HOME`, `CLAUDE_CONFIG_DIR`, `PATH`, `DOCKER_*`)
   *   never overwrite the host `docker` CLI's own environment.
   * - `forwardedSecrets`: passed via `-e KEY` (name-only) + `spawnCollect`
   *   child `env` so secret values never appear in `docker` argv.
   */
  splitExecEnv(options: ExecOptions = {}): {
    inlineEnv: Record<string, string>;
    forwardedSecrets: Record<string, string>;
  } {
    const forwarded = this.forwardedEnv(options.forwardEnv);
    const forwardedSet = new Set(this.forwardEnv);
    const inlineEnv: Record<string, string> = {};
    const forwardedSecrets: Record<string, string> = {};

    for (const [key, value] of Object.entries(forwarded)) {
      if (isHostDockerEnvKey(key)) {
        inlineEnv[key] = value;
      } else {
        forwardedSecrets[key] = value;
      }
    }

    if (options.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (forwardedSet.has(key) && !isHostDockerEnvKey(key)) {
          forwardedSecrets[key] = value;
        } else {
          inlineEnv[key] = value;
        }
      }
    }

    return { inlineEnv, forwardedSecrets };
  }

  /** Build the `docker exec` argv and host child process `env` for a command. */
  buildExecInvocation(
    workspace: Workspace,
    command: readonly string[],
    options: ExecOptions = {},
  ): { args: string[]; childEnv?: Record<string, string> } {
    const { inlineEnv, forwardedSecrets } = this.splitExecEnv(options);
    const secretKeys = Object.keys(forwardedSecrets);
    const args = dockerExecArgs(workspace.ref, command, {
      ...options,
      env: inlineEnv,
      envByName: secretKeys,
    });
    return {
      args,
      ...(secretKeys.length === 0 ? {} : { childEnv: forwardedSecrets }),
    };
  }

  /** True if the Docker CLI and daemon are reachable. */
  static async isAvailable(): Promise<boolean> {
    const result = await docker(["version", "--format", "{{.Server.Version}}"], 10_000);
    return result.exitCode === 0;
  }

  async provision(spec: ProvisionSpec): Promise<Workspace> {
    assertNotGitOption("repository path", spec.repoPath);
    assertNotGitOption("branch", spec.branch);
    assertNotGitOption("base branch", spec.baseBranch);

    const id = randomUUID();
    const name = `ghostrail-${id}`;
    const image = spec.image ?? DEFAULT_CONTAINER_IMAGE;
    const cloneParent = await mkdtemp(join(tmpdir(), "ghostrail-cc-"));
    const hostClone = join(cloneParent, id);

    try {
      const token = this.env.GH_TOKEN ?? this.env.GITHUB_TOKEN;
      const credArgs = cloneCredentialArgs(spec.repoPath, token !== undefined);
      const cloneOpts = containerCloneExecOptions(token, this.networkProvisionTimeoutMs);
      const clone = await spawnCollect(
        containerCloneArgs(spec.repoPath, hostClone, credArgs),
        cloneOpts,
      );
      if (clone.exitCode !== 0) throw new Error(`git clone failed: ${clone.stderr.trim()}`);

      // Repoint `origin` before the checkout, not after: both attach mode
      // (TJ-1675) and create mode (TJ-1703) fetch from it, and cloning from a
      // local path leaves origin on that path instead of the real remote.
      //
      // It has to happen regardless, because that path does not exist inside
      // the container, so the publish step's push would die with "does not
      // appear to be a git repository". The image's gh credential helper
      // authenticates the real URL from the forwarded token. When `repoPath` is
      // already a URL this `git -C` fails and origin is left exactly as it is.
      const gitOpts: ExecOptions = {
        timeoutMs: this.provisionTimeoutMs,
        env: { GIT_TERMINAL_PROMPT: "0" },
      };
      const sourceOrigin = await spawnCollect(originUrlArgs(spec.repoPath), gitOpts);
      const originUrl =
        sourceOrigin.exitCode === 0
          ? resolveRemoteUrl(sourceOrigin.stdout.trim(), spec.repoPath)
          : "";
      const repointed = originUrl !== "" && originUrl !== spec.repoPath;
      if (repointed) {
        const setUrl = await spawnCollect(setOriginArgs(hostClone, originUrl), gitOpts);
        if (setUrl.exitCode !== 0) {
          throw new Error(`git remote set-url origin failed: ${setUrl.stderr.trim()}`);
        }
      }

      // "create" fetches the base branch from the repointed origin so a stale
      // local checkout does not produce PRs against an outdated base (TJ-1703).
      // When `repoPath` is already a URL (repointed is false), the clone came
      // directly from the remote so no extra fetch is needed. "attach" fetches
      // the existing PR branch (TJ-1675).
      const effectiveOrigin = repointed
        ? originUrl
        : resolveRemoteUrl(spec.repoPath, process.cwd());
      const branch =
        spec.mode === "attach"
          ? await attachToBranch(hostClone, spec.branch, {
              originUrl: effectiveOrigin,
              token,
              timeoutMs: this.networkProvisionTimeoutMs,
            })
          : await createBranch(hostClone, spec.branch, spec.baseBranch, {
              fetchFromOrigin: repointed,
              originUrl: effectiveOrigin,
              token,
              timeoutMs: this.networkProvisionTimeoutMs,
              onWarn: this.onWarn,
            });
      if (branch.exitCode !== 0) throw new Error(`git checkout failed: ${branch.stderr.trim()}`);

      const thinBase = await resolveThinBundleBase(hostClone, spec.repoPath);

      const run = await this.runDocker(
        dockerRunArgs(name, image, this.mounts, this.homeDir),
        this.networkProvisionTimeoutMs,
      );
      if (run.exitCode !== 0) {
        // Best-effort cleanup in case docker created the container right before
        // timing out or failing to start.
        await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs).catch(() => {});
        throw new Error(`docker run failed: ${run.stderr.trim()}`);
      }

      const cp = await this.runDocker(
        dockerCpArgs(`${hostClone}/.`, name),
        this.networkProvisionTimeoutMs,
      );
      if (cp.exitCode !== 0) {
        await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs);
        throw new Error(`docker cp failed: ${cp.stderr.trim()}`);
      }

      // `docker cp` preserves host ownership, and the image runs as root, so
      // every git command would fail with "detected dubious ownership". Mark the
      // workspace safe before anything touches git. `--system` rather than
      // `--global`, because the agent runs with HOME redirected at the staged
      // Claude profile and a --global write would land in the wrong file.
      //
      // Only when the image actually has git. A container image is only required
      // to provide a shell (the clone happens on the host), and the conformance
      // default has no git at all; refusing to provision such an image would
      // break a backend that otherwise works. When git is absent nothing inside
      // the container can use it, so there is nothing to make safe.
      const hasGit = await this.runDocker(
        dockerExecArgs(name, ["sh", "-c", "command -v git >/dev/null 2>&1"], {}),
        this.provisionTimeoutMs,
      );
      if (hasGit.exitCode === 0) {
        const safe = await this.runDocker(
          dockerExecArgs(
            name,
            ["git", "config", "--system", "--add", "safe.directory", CONTAINER_WORKDIR],
            {},
          ),
          this.provisionTimeoutMs,
        );
        if (safe.exitCode !== 0) {
          await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs);
          throw new Error(
            `marking ${CONTAINER_WORKDIR} as a safe git directory failed: ${safe.stderr.trim()}`,
          );
        }

        // A fresh container has no git identity, and git refuses to commit
        // without one, so the publish step of an otherwise green run dies with
        // "Author identity unknown". Same reasoning as safe.directory above:
        // `--system` so it survives the agent's redirected HOME, and applied at
        // provision time so an image built before this change works too.
        const identityConfig: readonly (readonly [string, string])[] = [
          ["user.name", CONTAINER_GIT_IDENTITY.name],
          ["user.email", CONTAINER_GIT_IDENTITY.email],
        ];
        for (const [key, value] of identityConfig) {
          const identity = await this.runDocker(
            dockerExecArgs(name, ["git", "config", "--system", key, value], {}),
            this.provisionTimeoutMs,
          );
          if (identity.exitCode !== 0) {
            await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs);
            throw new Error(`setting the container's git ${key} failed: ${identity.stderr.trim()}`);
          }
        }
      }

      // The container shares no filesystem with the host, so a profile has to be
      // copied in; the agent then points HOME at the in-container path.
      let profilePath: string | undefined;
      if (spec.profileDir !== undefined) {
        const mk = await this.runDocker(
          dockerExecArgs(name, ["mkdir", "-p", CONTAINER_PROFILE_DIR], {}),
          this.provisionTimeoutMs,
        );
        if (mk.exitCode !== 0) {
          await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs);
          throw new Error(`profile mkdir failed: ${mk.stderr.trim()}`);
        }
        const cpProfile = await this.runDocker(
          dockerCpArgs(`${spec.profileDir}/.`, name, CONTAINER_PROFILE_DIR),
          this.provisionTimeoutMs,
        );
        if (cpProfile.exitCode !== 0) {
          await this.runDocker(dockerRmArgs(name), this.provisionTimeoutMs);
          throw new Error(`profile copy failed: ${cpProfile.stderr.trim()}`);
        }
        profilePath = CONTAINER_PROFILE_DIR;
      }

      const sourcePushOrigin = repointed
        ? await spawnCollect(originPushUrlArgs(spec.repoPath), gitOpts)
        : undefined;
      const pushOriginUrl =
        sourcePushOrigin !== undefined && sourcePushOrigin.exitCode === 0
          ? resolveRemoteUrl(sourcePushOrigin.stdout.trim(), spec.repoPath)
          : "";
      const effectivePushOrigin =
        pushOriginUrl !== "" && pushOriginUrl !== spec.repoPath ? pushOriginUrl : effectiveOrigin;
      this.originUrlByWorkspace.set(id, effectivePushOrigin);
      if (thinBase !== undefined) {
        this.baseShaByWorkspace.set(id, thinBase.baseSha);
        this.objectsDirByWorkspace.set(id, thinBase.objectsDir);
      }
      return {
        id,
        backend: KIND,
        ref: name,
        branch: spec.branch,
        ...(profilePath === undefined ? {} : { profilePath }),
      };
    } finally {
      await rm(cloneParent, { recursive: true, force: true });
    }
  }

  exec(
    workspace: Workspace,
    command: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const { args, childEnv } = this.buildExecInvocation(workspace, command, options);
    return spawnCollect(["docker", ...args], {
      ...(childEnv === undefined ? {} : { env: childEnv }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
  }

  stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const { args, childEnv } = this.buildExecInvocation(workspace, command, options);
    return spawnCollect(["docker", ...args], {
      onLog,
      ...(childEnv === undefined ? {} : { env: childEnv }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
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

    const baseSha = this.baseShaByWorkspace.get(workspace.id);
    const objectsDir = this.objectsDirByWorkspace.get(workspace.id);
    const containerBundlePath = `/tmp/ghostrail-push-${randomUUID()}.bundle`;
    const hostTempDir = await mkdtemp(join(tmpdir(), "ghostrail-cp-bundle-"));
    const hostBundlePath = join(hostTempDir, "push.bundle");
    const createBundle = (refs: readonly string[]): Promise<ExecResult> =>
      this.exec(
        workspace,
        ["git", "-c", "core.hooksPath=/dev/null", "bundle", "create", containerBundlePath, ...refs],
        { forwardEnv: false },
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

      const cpOut = await this.runDocker(
        ["cp", `${workspace.ref}:${containerBundlePath}`, hostBundlePath],
        this.networkProvisionTimeoutMs,
      );
      if (cpOut.exitCode !== 0) return cpOut;

      return await pushFromBundle({
        bundlePath: hostBundlePath,
        originUrl,
        branch: options.branch,
        ...(options.force === undefined ? {} : { force: options.force }),
        ...(options.forceWithLease === undefined ? {} : { forceWithLease: options.forceWithLease }),
        env: this.env,
        ...(usedThinBundle && objectsDir !== undefined ? { alternatesObjectsDir: objectsDir } : {}),
      });
    } finally {
      await this.exec(workspace, ["rm", "-f", containerBundlePath], { forwardEnv: false }).catch(
        () => {},
      );
      await rm(hostTempDir, { recursive: true, force: true });
    }
  }

  async teardown(workspace: Workspace): Promise<void> {
    this.originUrlByWorkspace.delete(workspace.id);
    this.baseShaByWorkspace.delete(workspace.id);
    this.objectsDirByWorkspace.delete(workspace.id);
    await this.runDocker(dockerRmArgs(workspace.ref), this.provisionTimeoutMs);
  }
}

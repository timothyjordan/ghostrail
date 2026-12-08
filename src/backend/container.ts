import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  assertNotGitOption,
  attachToBranch,
  createBranch,
  defaultWarn,
  originUrlArgs,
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
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  Workspace,
} from "./types.js";

const KIND = "container";

/** Build `git clone` argv with `--` terminator before positional arguments. */
export function containerCloneArgs(
  repoPath: string,
  hostClone: string,
  credArgs: readonly string[] = [],
): string[] {
  assertNotGitOption("repository path", repoPath);
  return ["git", ...credArgs, "clone", "--quiet", "--", repoPath, hostClone];
}

async function docker(args: readonly string[], timeoutMs?: number): Promise<ExecResult> {
  return spawnCollect(["docker", ...args], timeoutMs === undefined ? {} : { timeoutMs });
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
  /** Source of forwarded values; defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** Called when fetching the base branch from origin fails and provisioning falls back to the local base. */
  onWarn?: (message: string) => void;
}

export class ContainerBackend implements Backend {
  readonly kind = KIND;
  private readonly forwardEnv: readonly string[];
  private readonly env: Record<string, string | undefined>;
  private readonly onWarn: (message: string) => void;

  constructor(options: ContainerBackendOptions = {}) {
    this.forwardEnv = options.forwardEnv ?? [];
    this.env = options.env ?? process.env;
    this.onWarn = options.onWarn ?? defaultWarn;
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
    const hostClone = join(tmpdir(), "ghostrail-cc", id);
    await mkdir(join(tmpdir(), "ghostrail-cc"), { recursive: true });

    try {
      const token = this.env.GH_TOKEN ?? this.env.GITHUB_TOKEN;
      const credArgs = cloneCredentialArgs(spec.repoPath, token !== undefined);
      const cloneOpts = token === undefined ? {} : { env: { [CLONE_TOKEN_ENV]: token } };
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
      const sourceOrigin = await spawnCollect(originUrlArgs(spec.repoPath));
      const originUrl = sourceOrigin.exitCode === 0 ? sourceOrigin.stdout.trim() : "";
      const repointed = originUrl !== "" && originUrl !== spec.repoPath;
      if (repointed) {
        const setUrl = await spawnCollect(setOriginArgs(hostClone, originUrl));
        if (setUrl.exitCode !== 0) {
          throw new Error(`git remote set-url origin failed: ${setUrl.stderr.trim()}`);
        }
      }

      // "create" fetches the base branch from the repointed origin so a stale
      // local checkout does not produce PRs against an outdated base (TJ-1703).
      // When `repoPath` is already a URL (repointed is false), the clone came
      // directly from the remote so no extra fetch is needed. "attach" fetches
      // the existing PR branch (TJ-1675).
      const effectiveOrigin = repointed ? originUrl : spec.repoPath;
      const branch =
        spec.mode === "attach"
          ? await attachToBranch(hostClone, spec.branch, {
              originUrl: effectiveOrigin,
              token,
            })
          : await createBranch(hostClone, spec.branch, spec.baseBranch, {
              fetchFromOrigin: repointed,
              originUrl: effectiveOrigin,
              token,
              onWarn: this.onWarn,
            });
      if (branch.exitCode !== 0) throw new Error(`git checkout failed: ${branch.stderr.trim()}`);

      const run = await docker(dockerRunArgs(name, image));
      if (run.exitCode !== 0) throw new Error(`docker run failed: ${run.stderr.trim()}`);

      const cp = await docker(dockerCpArgs(`${hostClone}/.`, name));
      if (cp.exitCode !== 0) {
        await docker(dockerRmArgs(name));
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
      const hasGit = await docker(
        dockerExecArgs(name, ["sh", "-c", "command -v git >/dev/null 2>&1"], {}),
      );
      if (hasGit.exitCode === 0) {
        const safe = await docker(
          dockerExecArgs(
            name,
            ["git", "config", "--system", "--add", "safe.directory", CONTAINER_WORKDIR],
            {},
          ),
        );
        if (safe.exitCode !== 0) {
          await docker(dockerRmArgs(name));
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
          const identity = await docker(
            dockerExecArgs(name, ["git", "config", "--system", key, value], {}),
          );
          if (identity.exitCode !== 0) {
            await docker(dockerRmArgs(name));
            throw new Error(`setting the container's git ${key} failed: ${identity.stderr.trim()}`);
          }
        }
      }

      // The container shares no filesystem with the host, so a profile has to be
      // copied in; the agent then points HOME at the in-container path.
      let profilePath: string | undefined;
      if (spec.profileDir !== undefined) {
        const mk = await docker(dockerExecArgs(name, ["mkdir", "-p", CONTAINER_PROFILE_DIR], {}));
        if (mk.exitCode !== 0) {
          await docker(dockerRmArgs(name));
          throw new Error(`profile mkdir failed: ${mk.stderr.trim()}`);
        }
        const cpProfile = await docker(
          dockerCpArgs(`${spec.profileDir}/.`, name, CONTAINER_PROFILE_DIR),
        );
        if (cpProfile.exitCode !== 0) {
          await docker(dockerRmArgs(name));
          throw new Error(`profile copy failed: ${cpProfile.stderr.trim()}`);
        }
        profilePath = CONTAINER_PROFILE_DIR;
      }

      return {
        id,
        backend: KIND,
        ref: name,
        branch: spec.branch,
        ...(profilePath === undefined ? {} : { profilePath }),
      };
    } finally {
      await rm(hostClone, { recursive: true, force: true });
    }
  }

  exec(
    workspace: Workspace,
    command: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const opts = this.withForwardedEnv(options);
    return spawnCollect(["docker", ...dockerExecArgs(workspace.ref, command, opts)], {
      ...(opts.env === undefined ? {} : { env: opts.env }),
      ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
      ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }),
    });
  }

  stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const opts = this.withForwardedEnv(options);
    const args = dockerExecArgs(workspace.ref, command, opts);
    return spawnCollect(["docker", ...args], {
      onLog,
      ...(opts.env === undefined ? {} : { env: opts.env }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }),
    });
  }

  async teardown(workspace: Workspace): Promise<void> {
    await docker(dockerRmArgs(workspace.ref));
  }
}

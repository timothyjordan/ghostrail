import { chmod, lstat, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { assertNotGitOption } from "./attach.js";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "./git-credentials.js";
import { spawnCollect } from "./proc.js";
import type { ExecResult } from "./types.js";

const HEX_SHA_RE = /^[0-9a-f]{40,64}$/i;

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the git `objects` directory for a local repository path (either a
 * standard checkout with `.git/objects` or a bare repo with `objects`).
 * Returns `undefined` for remote URLs or paths without a local objects directory.
 */
export async function resolveLocalObjectsDir(repoPath: string): Promise<string | undefined> {
  const absRepo = resolve(repoPath);
  const gitObjects = join(absRepo, ".git", "objects");
  if (await isDirectory(gitObjects)) return gitObjects;
  const bareObjects = join(absRepo, "objects");
  if (await isDirectory(bareObjects)) return bareObjects;
  return undefined;
}

/**
 * Record the provisioned workspace's `HEAD` SHA and the local source repo's
 * `objects` directory when thin bundles can safely reuse local objects.
 *
 * Verifies `baseSha` is present in `repoPath` so a stale local checkout whose
 * clone fetched newer commits from `origin` falls back to a full bundle rather
 * than failing `git fetch` with missing prerequisite commits.
 */
export async function resolveThinBundleBase(
  workspaceDir: string,
  repoPath: string,
): Promise<{ baseSha: string; objectsDir: string } | undefined> {
  const objectsDir = await resolveLocalObjectsDir(repoPath);
  if (objectsDir === undefined) return undefined;

  const head = await spawnCollect([
    "git",
    "-C",
    workspaceDir,
    "-c",
    "core.hooksPath=/dev/null",
    "rev-parse",
    "HEAD",
  ]);
  const baseSha = head.exitCode === 0 ? head.stdout.trim() : "";
  if (!HEX_SHA_RE.test(baseSha)) return undefined;

  const hasBase = await spawnCollect([
    "git",
    "-C",
    repoPath,
    "-c",
    "core.hooksPath=/dev/null",
    "cat-file",
    "-e",
    `${baseSha}^{commit}`,
  ]);
  if (hasBase.exitCode !== 0) return undefined;

  return { baseSha, objectsDir };
}

export interface PushFromBundleOptions {
  /** Host path to a git bundle containing `refs/heads/<branch>`. */
  bundlePath: string;
  /** Trusted remote `origin` URL captured at provision time. */
  originUrl: string;
  /** Branch name (without `refs/heads/`). */
  branch: string;
  /** Force-push when true. Ignored when `forceWithLease` is set. */
  force?: boolean;
  /**
   * Optional expected remote commit SHA for `refs/heads/<branch>`. When set,
   * pushes with `--force-with-lease=refs/heads/<branch>:<sha>`.
   */
  forceWithLease?: string;
  /** Host environment source for `GH_TOKEN` / `GITHUB_TOKEN`; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * When true, keep the operator's ambient global/system git config on the host
   * `git push` invocation and leave global credential helpers active when no
   * `GH_TOKEN`/`GITHUB_TOKEN` inline helper is supplied. Defaults to `false`.
   */
  preserveOperatorGitConfig?: boolean;
  /**
   * Optional host git `objects` directory to wire into `<bareDir>/objects/info/alternates`
   * before `git fetch`, allowing thin bundles to reuse existing local objects.
   */
  alternatesObjectsDir?: string;
}

/**
 * Push a single branch from a git bundle to a trusted `originUrl` using a
 * fresh, isolated host bare repository.
 *
 * Because the push executes on the host from a brand-new bare repo with
 * `core.hooksPath=/dev/null` and `core.fsmonitor=false`, no untrusted
 * repo-local `.git/config`, `credential.helper`, `.git/hooks`, or container
 * binaries ever run with `GH_TOKEN` / `GITHUB_TOKEN`.
 *
 * By default (`preserveOperatorGitConfig` false), the push also sets
 * `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, and clears
 * `credential.helper=` before any inline GitHub token helper. When
 * `preserveOperatorGitConfig` is true (used by `LocalWorktreeBackend`), the
 * host push keeps the operator's global/system git config and only clears
 * `credential.helper=` when `GH_TOKEN` / `GITHUB_TOKEN` supplies an inline
 * helper.
 */
export async function pushFromBundle(options: PushFromBundleOptions): Promise<ExecResult> {
  assertNotGitOption("bundle path", options.bundlePath);
  assertNotGitOption("remote URL", options.originUrl);
  assertNotGitOption("branch", options.branch);

  // Guard against a container-side process swapping the bundle for a symlink
  // or a directory (crafted git repository) before `docker cp` copies it out.
  try {
    const bundleStat = await lstat(options.bundlePath);
    if (!bundleStat.isFile()) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Refusing to push from non-regular bundle path: ${options.bundlePath}`,
        durationMs: 0,
        timedOut: false,
      };
    }
  } catch (err) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `Bundle path is not readable: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: 0,
      timedOut: false,
    };
  }

  const sourceEnv = options.env ?? process.env;
  const token = sourceEnv.GH_TOKEN || sourceEnv.GITHUB_TOKEN || undefined;
  const preserveOperatorGitConfig = options.preserveOperatorGitConfig === true;
  const cleanHostEnv: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };

  const tempDir = await mkdtemp(join(tmpdir(), "ghostrail-push-"));
  try {
    await chmod(tempDir, 0o700);
    const bareDir = join(tempDir, "repo.git");

    const init = await spawnCollect(
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "init",
        "--bare",
        "--quiet",
        bareDir,
      ],
      { env: cleanHostEnv },
    );
    if (init.exitCode !== 0) return init;

    if (options.alternatesObjectsDir !== undefined) {
      const infoDir = join(bareDir, "objects", "info");
      await mkdir(infoDir, { recursive: true });
      await writeFile(join(infoDir, "alternates"), `${options.alternatesObjectsDir}\n`, "utf8");
    }

    const verified = await spawnCollect(
      [
        "git",
        "-C",
        bareDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "credential.helper=",
        "bundle",
        "verify",
        "--quiet",
        options.bundlePath,
      ],
      { env: cleanHostEnv },
    );
    if (verified.exitCode !== 0) return verified;

    const refspec = `refs/heads/${options.branch}:refs/heads/${options.branch}`;
    const fetched = await spawnCollect(
      [
        "git",
        "-C",
        bareDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "credential.helper=",
        "fetch",
        "--quiet",
        "--",
        options.bundlePath,
        refspec,
      ],
      { env: cleanHostEnv },
    );
    if (fetched.exitCode !== 0) return fetched;

    const credArgs = cloneCredentialArgs(options.originUrl, token !== undefined);
    const clearCredentialHelper = !preserveOperatorGitConfig || credArgs.length > 0;
    const pushEnv: Record<string, string> = preserveOperatorGitConfig
      ? {
          ...(sourceEnv.HOME === undefined ? {} : { HOME: sourceEnv.HOME }),
          ...(sourceEnv.XDG_CONFIG_HOME === undefined
            ? {}
            : { XDG_CONFIG_HOME: sourceEnv.XDG_CONFIG_HOME }),
          ...(sourceEnv.GIT_CONFIG_GLOBAL === undefined
            ? {}
            : { GIT_CONFIG_GLOBAL: sourceEnv.GIT_CONFIG_GLOBAL }),
          ...(sourceEnv.GIT_CONFIG_SYSTEM === undefined
            ? {}
            : { GIT_CONFIG_SYSTEM: sourceEnv.GIT_CONFIG_SYSTEM }),
          ...(sourceEnv.GIT_CONFIG_NOSYSTEM === undefined
            ? {}
            : { GIT_CONFIG_NOSYSTEM: sourceEnv.GIT_CONFIG_NOSYSTEM }),
          GIT_TERMINAL_PROMPT: "0",
          ...(token === undefined ? {} : { [CLONE_TOKEN_ENV]: token }),
        }
      : {
          ...cleanHostEnv,
          ...(token === undefined ? {} : { [CLONE_TOKEN_ENV]: token }),
        };

    if (options.forceWithLease !== undefined && !/^[0-9a-f]{7,40}$/i.test(options.forceWithLease)) {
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
        bareDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        ...(clearCredentialHelper ? ["-c", "credential.helper="] : []),
        ...credArgs,
        "push",
        ...forceArgs,
        "--",
        options.originUrl,
        refspec,
      ],
      { env: pushEnv },
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

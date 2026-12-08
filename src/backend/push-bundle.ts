import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { assertNotGitOption } from "./attach.js";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "./git-credentials.js";
import { spawnCollect } from "./proc.js";
import type { ExecResult } from "./types.js";

export interface PushFromBundleOptions {
  /** Host path to a git bundle containing `refs/heads/<branch>`. */
  bundlePath: string;
  /** Trusted remote `origin` URL captured at provision time. */
  originUrl: string;
  /** Branch name (without `refs/heads/`). */
  branch: string;
  /** Force-push when true. */
  force?: boolean;
  /** Host environment source for `GH_TOKEN` / `GITHUB_TOKEN`; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * Push a single branch from a git bundle to a trusted `originUrl` using a
 * fresh, isolated host bare repository.
 *
 * Because the push executes on the host from a brand-new bare repo with
 * `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`,
 * `core.hooksPath=/dev/null`, and `credential.helper=` cleared before any
 * inline GitHub token helper, no untrusted `.git/config`, `credential.helper`,
 * `.git/hooks`, or container binaries ever run with `GH_TOKEN` / `GITHUB_TOKEN`.
 */
export async function pushFromBundle(options: PushFromBundleOptions): Promise<ExecResult> {
  assertNotGitOption("bundle path", options.bundlePath);
  assertNotGitOption("remote URL", options.originUrl);
  assertNotGitOption("branch", options.branch);

  const sourceEnv = options.env ?? process.env;
  const token = sourceEnv.GH_TOKEN ?? sourceEnv.GITHUB_TOKEN;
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
      ["git", "-c", "core.hooksPath=/dev/null", "init", "--bare", "--quiet", bareDir],
      { env: cleanHostEnv },
    );
    if (init.exitCode !== 0) return init;

    const refspec = `refs/heads/${options.branch}:refs/heads/${options.branch}`;
    const fetched = await spawnCollect(
      [
        "git",
        "-C",
        bareDir,
        "-c",
        "core.hooksPath=/dev/null",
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
    const pushEnv: Record<string, string> = {
      ...cleanHostEnv,
      ...(token === undefined ? {} : { [CLONE_TOKEN_ENV]: token }),
    };

    return await spawnCollect(
      [
        "git",
        "-C",
        bareDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "credential.helper=",
        ...credArgs,
        "push",
        ...(options.force === true ? ["--force"] : []),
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

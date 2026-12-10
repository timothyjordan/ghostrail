import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnvFile } from "./env-file.js";

/** The account-level secrets file inside the global config dir. */
export const GLOBAL_SECRETS_FILE = "secrets.env";
/** The repo-local secrets file (gitignored). */
export const REPO_SECRETS_FILE = ".ghostrail.env";

/**
 * Explicit allowlist of keys accepted from a repository-local `.ghostrail.env`
 * file. Restricting repo-local env loading to known credentials and
 * ghostrail-specific settings prevents untrusted repositories from overriding
 * execution or path control variables such as `PATH`, `LD_PRELOAD`,
 * `NODE_OPTIONS`, `GIT_EXEC_PATH`, or `GHOSTRAIL_HOME`.
 */
export const ALLOWED_REPO_ENV_KEYS: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "MUSE_API_KEY",
  "ANTIGRAVITY_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "LINEAR_API_KEY",
  "GHOSTRAIL_BOARD_TOKEN",
  "GHOSTRAIL_SELF_LOGINS",
]);

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export interface LoadedEnv {
  /** Merged file overrides, repo winning over global. */
  overrides: Record<string, string>;
  globalPath: string;
  repoPath: string;
}

/**
 * Load credential overrides from the global secrets file and then the repo-local
 * file, with the repo file winning over the global one. Either file may be
 * absent. Only keys in {@link ALLOWED_REPO_ENV_KEYS} are accepted from the
 * repo-local file; all other repo-local keys are ignored. These overrides sit
 * above the process environment (see {@link applyOverrides}), giving the final
 * precedence: repo > global > env.
 */
export async function loadEnvOverrides(globalDir: string, repoDir: string): Promise<LoadedEnv> {
  const globalPath = join(globalDir, GLOBAL_SECRETS_FILE);
  const repoPath = join(repoDir, REPO_SECRETS_FILE);
  const globalRaw = await readIfPresent(globalPath);
  const repoRaw = await readIfPresent(repoPath);
  const repoOverrides: Record<string, string> = {};
  if (repoRaw !== undefined) {
    for (const [key, value] of Object.entries(parseEnvFile(repoRaw))) {
      if (ALLOWED_REPO_ENV_KEYS.has(key)) {
        repoOverrides[key] = value;
      }
    }
  }
  const overrides = {
    ...(globalRaw === undefined ? {} : parseEnvFile(globalRaw)),
    ...repoOverrides,
  };
  return { overrides, globalPath, repoPath };
}

/**
 * Apply overrides onto an environment map in place. The process environment is
 * the base; each override key replaces it, so a file value wins over an ambient
 * env var of the same name (the user's chosen precedence).
 */
export function applyOverrides(
  env: Record<string, string | undefined>,
  overrides: Record<string, string>,
): void {
  for (const [key, value] of Object.entries(overrides)) {
    env[key] = value;
  }
}

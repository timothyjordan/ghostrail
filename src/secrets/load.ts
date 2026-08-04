import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnvFile } from "./env-file.js";

/** The account-level secrets file inside the global config dir. */
export const GLOBAL_SECRETS_FILE = "secrets.env";
/** The repo-local secrets file (gitignored). */
export const REPO_SECRETS_FILE = ".ghostrail.env";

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
 * absent. These overrides sit above the process environment (see
 * {@link applyOverrides}), giving the final precedence: repo > global > env.
 */
export async function loadEnvOverrides(globalDir: string, repoDir: string): Promise<LoadedEnv> {
  const globalPath = join(globalDir, GLOBAL_SECRETS_FILE);
  const repoPath = join(repoDir, REPO_SECRETS_FILE);
  const globalRaw = await readIfPresent(globalPath);
  const repoRaw = await readIfPresent(repoPath);
  const overrides = {
    ...(globalRaw === undefined ? {} : parseEnvFile(globalRaw)),
    ...(repoRaw === undefined ? {} : parseEnvFile(repoRaw)),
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

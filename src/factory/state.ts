import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { spawnCollect } from "../backend/proc.js";
import type { GhostrailConfig } from "../config/schema.js";
import { canonicalRepoId, localRepoId } from "../global/repo-id.js";
import { repoStateDir } from "../global/state-dir.js";
import type { GlobalEnv } from "../global/store.js";
import { resolveGreenroomConfigPath } from "../init/greenroom.js";
import { type CheckoutResult, ensureManagedCheckout } from "./checkout.js";

/** The store directory a pre-TJ-1585 ghostrail kept inside its checkout. */
export const LEGACY_STORE_DIR = ".factory";

/**
 * The identity of the repo a checkout belongs to.
 *
 * `[factory].source` wins when set, matching `resolveRepoSlug`: a factory that
 * clones from a URL is that repo's factory wherever the command was typed. The
 * checkout's `origin` is the fallback, and a repo with neither is keyed on its
 * path, marked so it is visibly path-keyed.
 */
export async function repoIdFor(repoPath: string, config?: GhostrailConfig): Promise<string> {
  const source = config?.factory.source;
  if (source !== undefined) {
    const fromSource = canonicalRepoId(source);
    if (fromSource !== undefined) return fromSource;
  }
  const origin = await spawnCollect(["git", "-C", repoPath, "remote", "get-url", "origin"]);
  const fromOrigin = origin.exitCode === 0 ? canonicalRepoId(origin.stdout) : undefined;
  return fromOrigin ?? localRepoId(repoPath);
}

/**
 * Where this checkout's ghostrail keeps its state, and the legacy directory it
 * used to keep it in.
 *
 * Both, because every caller that needs the new path also needs to know whether
 * there is something at the old one to carry over.
 */
export async function stateDirFor(
  repoPath: string,
  config?: GhostrailConfig,
  env: GlobalEnv = process.env,
  home: string = homedir(),
): Promise<{ dir: string; legacy: string; repoId: string }> {
  const repoId = await repoIdFor(repoPath, config);
  return {
    repoId,
    dir: repoStateDir(repoId, env, home),
    legacy: join(repoPath, LEGACY_STORE_DIR),
  };
}

/** What {@link migrateLegacyStore} did, so the caller can report it honestly. */
export type MigrationOutcome =
  | { kind: "nothing-to-do" }
  | { kind: "migrated"; from: string; to: string }
  | { kind: "already-populated"; from: string; to: string }
  | { kind: "failed"; from: string; to: string; error: string };

/** True when `dir` exists and holds at least one entry. */
async function hasContent(dir: string): Promise<boolean> {
  try {
    if (!(await stat(dir)).isDirectory()) return false;
    return (await readdir(dir)).length > 0;
  } catch {
    return false;
  }
}

/**
 * Carry a checkout's `.factory` over to the repo's state directory.
 *
 * Copies rather than moves, and never deletes the original. A move that half
 * succeeds loses a run history that exists nowhere else, and the cost of
 * leaving a stale directory behind is one line of output telling the operator
 * they can remove it. They can see it; the tool cannot see what it destroyed.
 *
 * Skipped when the destination already holds anything. That is what makes this
 * idempotent, and it is also the answer to two checkouts of one repo each
 * having their own `.factory`: the first is carried over and the second is
 * reported rather than silently merged into or clobbering it. Merging two event
 * logs is possible, but choosing which history is the real one is not a
 * decision to make on someone's behalf.
 */
export async function migrateLegacyStore(legacy: string, dir: string): Promise<MigrationOutcome> {
  if (!(await hasContent(legacy))) return { kind: "nothing-to-do" };
  if (await hasContent(dir)) return { kind: "already-populated", from: legacy, to: dir };
  const staging = `${dir}.migrating-${randomUUID()}`;
  try {
    await mkdir(dirname(dir), { recursive: true });
    await cp(legacy, staging, { recursive: true });
    // Verified before it is moved into place: `cp` resolving is not proof the
    // copy is readable, and this is the only claim the operator has that their
    // history survived.
    if (!(await hasContent(staging))) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      return { kind: "failed", from: legacy, to: dir, error: "the copy left nothing behind" };
    }
    await rename(staging, dir);
    return { kind: "migrated", from: legacy, to: dir };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    // If another process populated `dir` concurrently, report that honestly.
    if (await hasContent(dir)) {
      return { kind: "already-populated", from: legacy, to: dir };
    }
    return {
      kind: "failed",
      from: legacy,
      to: dir,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** One line describing an outcome, or undefined when there is nothing to say. */
export function describeMigration(outcome: MigrationOutcome): string | undefined {
  switch (outcome.kind) {
    case "nothing-to-do":
      return undefined;
    case "migrated":
      return `carried this repo's run history over to ${outcome.to}; ${outcome.from} is now unused and safe to delete`;
    case "already-populated":
      return `left ${outcome.from} alone: ${outcome.to} already holds history for this repo, and merging two histories is not a choice to make for you`;
    case "failed":
      return `could not carry ${outcome.from} over to ${outcome.to} (${outcome.error}); the original is untouched`;
  }
}

/**
 * The clone URL for this repo: `[factory].source` when set, else the checkout's
 * own origin. Undefined for a repo with no remote, which cannot be cloned and
 * must keep using the checkout it lives in.
 */
export async function cloneSourceFor(
  repoPath: string,
  config?: GhostrailConfig,
): Promise<string | undefined> {
  const source = config?.factory.source;
  if (source !== undefined && source.length > 0) return source;
  const origin = await spawnCollect(["git", "-C", repoPath, "remote", "get-url", "origin"]);
  if (origin.exitCode !== 0) return undefined;
  const url = origin.stdout.trim();
  return url.length === 0 ? undefined : url;
}

/**
 * Where worktrees should be made from: ghostrail's own clone when it can have
 * one, else the operator's checkout.
 *
 * Falls back rather than failing, in every case. A repo with no remote has
 * nothing to clone; a clone that cannot be made or fetched leaves the old
 * borrow-your-checkout behavior in place. Neither is worth refusing to run
 * over, and both are worth saying out loud.
 */
export async function resolveWorkRepo(options: {
  repoPath: string;
  stateDir: string;
  config: GhostrailConfig;
  env?: NodeJS.ProcessEnv;
}): Promise<{ path?: string; note?: string }> {
  const { repoPath, stateDir, config } = options;
  if (!config.backend.managedCheckout) return {};
  // A backend that clones per run has no use for one kept between runs.
  if (config.backend.kind !== "local-worktree") return {};

  const source = await cloneSourceFor(repoPath, config);
  if (source === undefined) {
    return { note: `${repoPath} has no remote, so runs use this checkout directly` };
  }

  const result: CheckoutResult = await ensureManagedCheckout({
    stateDir,
    source,
    baseBranch: config.factory.baseBranch,
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  if (result.kind === "unavailable") {
    return { note: `using ${repoPath} for worktrees: ${result.reason}` };
  }
  return {
    path: result.path,
    ...(result.fetched ? {} : { note: `could not fetch ${source}; runs branch from a stale base` }),
  };
}

/**
 * A repo's state directory, resolved the way a run resolves it, from the repo
 * itself.
 *
 * The dashboard needs the same answer the watcher reaches, and reaching it
 * means reading the config for `[factory].source` and otherwise asking git for
 * the origin. Deriving it from the registry instead is what made the two
 * disagree: a registry entry written before repo identities has no `repo`, and
 * falling back to its path keys a directory nothing ever writes to.
 *
 * Memoised for the life of the process. A listing asks per ghostrail per
 * request, and a repo's origin does not change between two page refreshes. A
 * rename is picked up on the next restart, which is the same freshness the
 * registry itself has.
 */
const stateDirMemo = new Map<string, string>();

export async function resolveStateDir(
  repoPath: string,
  env: GlobalEnv = process.env,
  home: string = homedir(),
): Promise<string> {
  const memoKey = `${repoPath}\0${env.GHOSTRAIL_HOME ?? ""}\0${env.XDG_CONFIG_HOME ?? ""}\0${home}`;
  const memo = stateDirMemo.get(memoKey);
  if (memo !== undefined) return memo;
  const config = await configAt(repoPath, env, home);
  const { dir } = await stateDirFor(repoPath, config, env, home);
  stateDirMemo.set(memoKey, dir);
  return dir;
}

/**
 * A repo's parsed layered config (global < repo < deployment), or undefined
 * when it has none or it does not parse.
 *
 * Best-effort: a surface that only reads state should still work against a repo
 * whose config is mid-edit, falling back to keying on the checkout's origin.
 */
async function configAt(
  repoPath: string,
  env: GlobalEnv,
  home: string,
): Promise<GhostrailConfig | undefined> {
  const configPath = await resolveGreenroomConfigPath(repoPath);
  if (configPath === undefined) return undefined;
  const { loadLayeredConfigForRepo } = await import("../config/deployment.js");
  const loaded = await loadLayeredConfigForRepo({
    repoPath,
    configPath,
    env,
    home,
  });
  return loaded.parsed.ok ? loaded.parsed.value : undefined;
}

import { cp, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { spawnCollect } from "../backend/proc.js";
import type { GhostrailConfig } from "../config/schema.js";
import { canonicalRepoId, localRepoId } from "../global/repo-id.js";
import { repoStateDir } from "../global/state-dir.js";
import type { GlobalEnv } from "../global/store.js";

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
  try {
    await cp(legacy, dir, { recursive: true });
    // Verified before it is reported as done: `cp` resolving is not proof the
    // destination is readable, and this is the only claim the operator has that
    // their history survived.
    if (!(await hasContent(dir))) {
      return { kind: "failed", from: legacy, to: dir, error: "the copy left nothing behind" };
    }
    return { kind: "migrated", from: legacy, to: dir };
  } catch (error) {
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

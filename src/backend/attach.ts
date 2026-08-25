import { spawnCollect } from "./proc.js";
import type { ExecResult } from "./types.js";

/**
 * Checking out an existing branch in a fresh clone.
 *
 * `git clone <local-path>` copies the source's `refs/heads/*` and nothing else:
 * a branch the source knows only as `refs/remotes/origin/<branch>` is simply
 * absent from the clone, so `git checkout <branch>` fails with "pathspec ...
 * did not match any file(s) known to git". That is every factory PR branch on
 * a machine that did not open it, which is the common case as soon as more
 * than one clone or machine is involved (TJ-1675).
 *
 * The fix is to fetch the branch from the real remote before checking it out,
 * rather than hoping a local ref survived the clone. Pure arg builders here so
 * the sequence is testable without a repo, a network, or a container.
 */

/** Read the origin URL of the repo being cloned from. */
export function originUrlArgs(repoPath: string): string[] {
  return ["git", "-C", repoPath, "remote", "get-url", "origin"];
}

/** Point a clone's `origin` at `url`. */
export function setOriginArgs(dir: string, url: string): string[] {
  return ["git", "-C", dir, "remote", "set-url", "origin", url];
}

/**
 * Fetch one branch from `origin` into `FETCH_HEAD`.
 *
 * A single named branch rather than a full fetch: the pass needs exactly one,
 * and a factory repo can carry hundreds of stale branches.
 */
export function fetchBranchArgs(dir: string, branch: string): string[] {
  return ["git", "-C", dir, "fetch", "--quiet", "origin", branch];
}

/**
 * Check out the branch just fetched. `-B` from `FETCH_HEAD` rather than a bare
 * checkout, so it works whether or not a local ref of that name survived the
 * clone, and so the working tree matches the remote rather than a stale local
 * copy of it.
 */
export function checkoutFetchedArgs(dir: string, branch: string): string[] {
  return ["git", "-C", dir, "checkout", "-B", branch, "FETCH_HEAD"];
}

/** Check out an existing local branch, the fallback when no remote has it. */
export function checkoutLocalArgs(dir: string, branch: string): string[] {
  return ["git", "-C", dir, "checkout", branch];
}

/**
 * Check out an existing branch in a fresh clone: fetch it from `origin` first,
 * because a clone of a local path carries only that path's local heads, so a
 * branch it knows only as `origin/<branch>` is absent here (TJ-1675).
 *
 * Falls back to a plain checkout when the fetch fails, which covers an offline
 * host and a repo whose origin is unreachable or absent: if a local ref did
 * survive the clone, that still works, and if it did not, the checkout's own
 * error is the one worth reporting.
 */
export async function attachToBranch(dir: string, branch: string): Promise<ExecResult> {
  const fetched = await spawnCollect(fetchBranchArgs(dir, branch));
  return fetched.exitCode === 0
    ? await spawnCollect(checkoutFetchedArgs(dir, branch))
    : await spawnCollect(checkoutLocalArgs(dir, branch));
}

/** Create `branch` off `baseBranch`, for `mode: "create"`. */
export function checkoutNewArgs(dir: string, branch: string, baseBranch: string): string[] {
  return ["git", "-C", dir, "checkout", "-B", branch, baseBranch];
}

import { stat } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { assertNotGitOption } from "../backend/attach.js";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "../backend/git-credentials.js";
import { spawnCollect } from "../backend/proc.js";

/**
 * The clone ghostrail owns, so `local-worktree` stops borrowing yours.
 *
 * Borrowing has two costs. Deleting your checkout breaks the ghostrail, whose
 * unit stays enabled pointing at a directory that is gone. And your own git
 * work shares an object store with every run in flight, so a `git gc` or a
 * `git worktree prune` reaches into their workspaces.
 *
 * Bare on purpose. Nothing is ever checked out here: worktrees are, and a bare
 * repo has no current branch, which is what lets the base ref be updated after
 * a fetch even while worktrees are live.
 */

/** The managed clone's directory inside a repo's state directory. */
export const MANAGED_CHECKOUT_DIR = "checkout";

/** Where a repo's managed clone lives, given its state directory. */
export function managedCheckoutPath(stateDir: string): string {
  return join(stateDir, MANAGED_CHECKOUT_DIR);
}

/** Build `git clone --bare` argv with `--` terminator before positional arguments. */
export function managedCloneArgs(
  source: string,
  path: string,
  credArgs: readonly string[] = [],
): string[] {
  assertNotGitOption("source", source);
  return ["git", ...credArgs, "clone", "--quiet", "--bare", "--", source, path];
}

/** Ready to use, or a reason the caller should fall back to the checkout. */
export type CheckoutResult =
  | { kind: "ready"; path: string; fetched: boolean }
  | { kind: "unavailable"; reason: string };

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Token-bearing clone args, matching what the container backend already does. */
function credentials(
  source: string,
  env: NodeJS.ProcessEnv,
): {
  args: readonly string[];
  options: { env?: Record<string, string> };
} {
  const token = env.GH_TOKEN ?? env.GITHUB_TOKEN;
  return {
    args: cloneCredentialArgs(source, token !== undefined),
    options: token === undefined ? {} : { env: { [CLONE_TOKEN_ENV]: token } },
  };
}

/**
 * Make sure this repo has a managed clone, and that it is current.
 *
 * Never throws and never fails a run. A clone that cannot be made or fetched
 * returns `unavailable` with a reason, and the caller falls back to the
 * operator's checkout: running against a slightly awkward workspace beats
 * refusing to run because the network is down.
 */
export async function ensureManagedCheckout(options: {
  stateDir: string;
  /** Clone URL: `[factory].source`, else the checkout's own origin. */
  source: string;
  baseBranch: string;
  env?: NodeJS.ProcessEnv;
}): Promise<CheckoutResult> {
  const { stateDir, source, baseBranch } = options;
  if (source.startsWith("-")) {
    return { kind: "unavailable", reason: 'invalid source: must not start with "-"' };
  }
  if (baseBranch.startsWith("-")) {
    return { kind: "unavailable", reason: 'invalid base branch: must not start with "-"' };
  }
  const env = options.env ?? process.env;
  const path = managedCheckoutPath(stateDir);
  const cred = credentials(source, env);

  if (!(await isDir(path))) {
    const clone = await spawnCollect(managedCloneArgs(source, path, cred.args), cred.options);
    if (clone.exitCode !== 0) {
      return { kind: "unavailable", reason: `clone failed: ${clone.stderr.trim()}` };
    }
    // `--bare` leaves no fetch refspec, so a later `git fetch` would update
    // nothing. Setting the ordinary one keeps remote-tracking refs separate
    // from the branches worktrees create, so a fetch can never fight a run.
    await spawnCollect([
      "git",
      "-C",
      path,
      "config",
      "remote.origin.fetch",
      "+refs/heads/*:refs/remotes/origin/*",
    ]);
  }

  const fetch = await spawnCollect(
    ["git", "-C", path, ...cred.args, "fetch", "--quiet", "--", "origin"],
    cred.options,
  );
  if (fetch.exitCode !== 0) {
    // A stale clone still works; it just branches from an older base. Saying so
    // beats failing, and beats silently producing a run against last week.
    return { kind: "ready", path, fetched: false };
  }

  // Move the base branch up to what origin says. Without this a run branches
  // from whatever the base was when the clone was made. Safe with worktrees
  // live: they are on `ghostrail/*` branches, and a bare repo has no current
  // branch for git to refuse to move.
  await spawnCollect([
    "git",
    "-C",
    path,
    "update-ref",
    `refs/heads/${baseBranch}`,
    `refs/remotes/origin/${baseBranch}`,
  ]);

  return { kind: "ready", path, fetched: true };
}

import { join } from "node:path";
import { repoKey } from "./repo-id.js";
import type { GlobalEnv } from "./store.js";

/**
 * Where a ghostrail's state lives: its runs, events, artifacts, lock, pause
 * flag, and respond watermarks.
 *
 * Outside the repo, keyed by the repo's identity. Inside the checkout, all of
 * it was per-directory, so two clones of one repo had two stores and two locks
 * and therefore raced each other, split their history, and each got a full
 * `max_cost_usd_per_run` ceiling of their own.
 */

/**
 * The root for ghostrail's state, honouring `$XDG_STATE_HOME`.
 *
 * State, not config, so this is the state dir rather than the config dir the
 * registry and `secrets.env` live in. The XDG spec is explicit that state is
 * for data that persists between runs but is neither configuration nor a cache,
 * which is exactly a run history.
 *
 * `GHOSTRAIL_HOME` still wins, as it does for the global dir: a caller who has
 * pinned everything to one directory means it, and splitting their state
 * somewhere else would be a surprise. Tests rely on this too.
 */
export function stateHome(env: GlobalEnv, homedir: string): string {
  if (env.GHOSTRAIL_HOME !== undefined && env.GHOSTRAIL_HOME.length > 0) {
    return join(env.GHOSTRAIL_HOME, "state");
  }
  const base =
    env.XDG_STATE_HOME !== undefined && env.XDG_STATE_HOME.length > 0
      ? env.XDG_STATE_HOME
      : join(homedir, ".local", "state");
  return join(base, "ghostrail");
}

/**
 * The state directory for one repo: `<stateHome>/repos/<key>`.
 *
 * `repos/` rather than the root so the layout has room for state that belongs
 * to the account rather than to a repo, without a future addition colliding
 * with a repo whose key happens to match.
 */
export function repoStateDir(repoId: string, env: GlobalEnv, homedir: string): string {
  return join(stateHome(env, homedir), "repos", repoKey(repoId));
}

import { isAbsolute, resolve } from "node:path";
import process from "node:process";
import { CLONE_TOKEN_ENV, cloneCredentialArgs } from "./git-credentials.js";
import { spawnCollect } from "./proc.js";
import type { ExecOptions, ExecResult } from "./types.js";

/**
 * Checking out an existing branch or creating one off the current remote base
 * in a fresh clone (or local worktree).
 *
 * `git clone <local-path>` copies the source's `refs/heads/*` and nothing else:
 * a branch the source knows only as `refs/remotes/origin/<branch>` is absent
 * from the clone (TJ-1675), and a stale local checkout's `main` is copied
 * verbatim so `create` mode silently branches from an outdated base (TJ-1703).
 *
 * The fix for both modes is to fetch the target branch from the real `origin`
 * before checking out, using the same token-free credential helper as `clone`
 * so private GitHub repos work without persisting a token in `origin`. Pure
 * arg builders live here so the sequence is testable without a repo, network,
 * or container.
 */

/** Options for fetching a branch from `origin` with optional GitHub HTTPS auth. */
export interface FetchBranchOptions {
  /** The `origin` URL, used to decide whether GitHub HTTPS credentials apply. */
  originUrl?: string;
  /** GitHub token for private HTTPS repos, passed via env to the inline helper. */
  token?: string;
  /** Optional timeout for the `git fetch` subprocess. */
  timeoutMs?: number;
}

/** Options for fetching a base branch before branching from it. */
export interface FetchBaseOptions extends FetchBranchOptions {
  /** Called when the fetch fails and provisioning falls back to the local base. */
  onWarn?: (message: string) => void;
}

/** Options for creating a new branch in a fresh clone. */
export interface CreateBranchOptions extends FetchBaseOptions {
  /**
   * When true, fetch `baseBranch` from `origin` before branching, falling back
   * to local `baseBranch` with a warning if the fetch fails. Set to false when
   * the clone was already made directly from a remote URL or when the source
   * repo has no `origin` remote.
   */
  fetchFromOrigin?: boolean;
}

/** Default warning sink when no logger callback is provided. */
export function defaultWarn(message: string): void {
  process.stderr.write(`[warn] ${message}\n`);
}

/** Reject values starting with `-` so git cannot parse them as option flags. */
export function assertNotGitOption(label: string, value: string): void {
  if (value.startsWith("-")) {
    throw new Error(`Invalid git ${label}: must not start with "-" (got ${JSON.stringify(value)})`);
  }
}

/** Read the origin URL of the repo being cloned from. */
export function originUrlArgs(repoPath: string): string[] {
  return ["git", "-C", repoPath, "remote", "get-url", "origin"];
}

/** Read the origin push URL of the repo (falls back to the fetch URL when pushurl is unset). */
export function originPushUrlArgs(repoPath: string): string[] {
  return ["git", "-C", repoPath, "remote", "get-url", "--push", "origin"];
}

/**
 * Resolve a git remote URL read from `repoPath` so relative local paths
 * (such as `../upstream.git`) remain valid when used from another working
 * directory (for example, a temporary clone or bundle-push bare repo).
 *
 * Remote URLs (`scheme://...`), scp-style remotes (`[user@]host:path`), and
 * absolute filesystem paths are returned unchanged.
 */
export function resolveRemoteUrl(url: string, repoPath: string): string {
  if (url === "") return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) return url;
  if (/^[a-zA-Z]:[\\/]/.test(url)) return url;
  const colonIdx = url.indexOf(":");
  const slashIdx = url.indexOf("/");
  if (colonIdx > 0 && (slashIdx === -1 || colonIdx < slashIdx)) return url;
  if (isAbsolute(url)) return url;
  return resolve(repoPath, url);
}

/** Point a clone's `origin` at `url`. */
export function setOriginArgs(dir: string, url: string): string[] {
  assertNotGitOption("remote URL", url);
  return ["git", "-C", dir, "remote", "set-url", "origin", url];
}

/**
 * Fetch one branch from `origin` into `FETCH_HEAD`.
 *
 * A single named branch rather than a full fetch: the pass needs exactly one,
 * and a factory repo can carry hundreds of stale branches. Optional `credArgs`
 * (from {@link cloneCredentialArgs}) are placed before `-C` as top-level `git`
 * config flags so private GitHub HTTPS remotes authenticate without writing a
 * token into the repository config.
 */
export function fetchBranchArgs(
  dir: string,
  branch: string,
  credArgs: readonly string[] = [],
): string[] {
  assertNotGitOption("branch", branch);
  return ["git", ...credArgs, "-C", dir, "fetch", "--quiet", "--", "origin", branch];
}

/** Default timeout for non-interactive git fetch operations (120s). */
export const DEFAULT_GIT_FETCH_TIMEOUT_MS = 120_000;

/**
 * Exec options for a non-interactive `git fetch`: disables terminal credential
 * prompts so an unreachable or unauthorized remote fails fast, bounds runtime
 * with a default timeout, and passes the token via {@link CLONE_TOKEN_ENV}
 * when present.
 */
export function fetchBranchExecOptions(
  token?: string,
  timeoutMs: number = DEFAULT_GIT_FETCH_TIMEOUT_MS,
): ExecOptions {
  return {
    timeoutMs,
    env: {
      GIT_TERMINAL_PROMPT: "0",
      ...(token === undefined ? {} : { [CLONE_TOKEN_ENV]: token }),
    },
  };
}

/** Fetch one named branch from `origin` into `FETCH_HEAD`. */
export async function fetchBranch(
  dir: string,
  branch: string,
  options: FetchBranchOptions = {},
): Promise<ExecResult> {
  const credArgs =
    options.originUrl === undefined
      ? []
      : cloneCredentialArgs(options.originUrl, options.token !== undefined);
  return spawnCollect(
    fetchBranchArgs(dir, branch, credArgs),
    fetchBranchExecOptions(options.token, options.timeoutMs),
  );
}

/**
 * Check out the branch just fetched. `-B` from `FETCH_HEAD` rather than a bare
 * checkout, so it works whether or not a local ref of that name survived the
 * clone, and so the working tree matches the remote rather than a stale local
 * copy of it.
 */
export function checkoutFetchedArgs(dir: string, branch: string): string[] {
  assertNotGitOption("branch", branch);
  return ["git", "-C", dir, "checkout", "-B", branch, "FETCH_HEAD"];
}

/** Check out an existing local branch, the fallback when no remote has it. */
export function checkoutLocalArgs(dir: string, branch: string): string[] {
  assertNotGitOption("branch", branch);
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
export async function attachToBranch(
  dir: string,
  branch: string,
  options: FetchBranchOptions = {},
): Promise<ExecResult> {
  const fetched = await fetchBranch(dir, branch, options);
  return fetched.exitCode === 0
    ? await spawnCollect(checkoutFetchedArgs(dir, branch))
    : await spawnCollect(checkoutLocalArgs(dir, branch));
}

/** Create `branch` off `baseBranch`, for `mode: "create"`. */
export function checkoutNewArgs(dir: string, branch: string, baseBranch: string): string[] {
  assertNotGitOption("branch", branch);
  assertNotGitOption("base branch", baseBranch);
  return ["git", "-C", dir, "checkout", "-B", branch, baseBranch];
}

/**
 * Fetch `baseBranch` from `origin` and return `"FETCH_HEAD"` when it succeeds.
 * When the fetch fails (offline host, unreachable remote, missing ref), warn
 * clearly and return `baseBranch` so the caller falls back to the local ref
 * instead of failing or proceeding silently (TJ-1703).
 */
export async function resolveFetchedBase(
  dir: string,
  baseBranch: string,
  options: FetchBaseOptions = {},
): Promise<string> {
  const fetched = await fetchBranch(dir, baseBranch, options);
  if (fetched.exitCode === 0) return "FETCH_HEAD";
  const reason = fetched.stderr.trim() || fetched.stdout.trim() || `exit ${fetched.exitCode}`;
  const warn = options.onWarn ?? defaultWarn;
  warn(
    `could not fetch base branch "${baseBranch}" from origin (${reason}); branching from local "${baseBranch}" instead`,
  );
  return baseBranch;
}

/**
 * Create `branch` off `baseBranch` in a fresh clone. When `fetchFromOrigin` is
 * true, fetches `baseBranch` from `origin` first so the new branch starts at
 * the current remote tip rather than a stale local checkout (TJ-1703).
 */
export async function createBranch(
  dir: string,
  branch: string,
  baseBranch: string,
  options: CreateBranchOptions = {},
): Promise<ExecResult> {
  const startPoint =
    options.fetchFromOrigin === true
      ? await resolveFetchedBase(dir, baseBranch, options)
      : baseBranch;
  return spawnCollect(checkoutNewArgs(dir, branch, startPoint));
}

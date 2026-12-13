import { createHash } from "node:crypto";
import { spawnCollect } from "../backend/proc.js";
import type { BranchPrSummary, GitHost } from "../publish/githost.js";
import type { LearnCandidate } from "./discover.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

export const LEARN_KEY_VERSION = "v1";
export const LEARN_INPUTS_MARKER_PREFIX = "ghostrail-learn-inputs-sha";
export const LEGACY_IMPROVE_MARKER_PREFIX = "improve-inputs-sha";

/** Build the hidden HTML marker embedded in learn PR bodies for idempotency. */
export function formatLearnInputsMarker(key: string): string {
  return `<!-- ${LEARN_INPUTS_MARKER_PREFIX}: ${key} -->`;
}

/**
 * Compute a local git-only fingerprint for `candidate` (zero network calls) so
 * unchanged handled candidates can skip repeated GitHub/tracker comment polling.
 */
export function computeGitFingerprint(candidate: LearnCandidate): string {
  const hash = createHash("sha256");
  const sortedFiles = [...candidate.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sortedFiles) {
    hash.update(`file:${file.path}\0`);
    hash.update(`baseline:${file.baselineSha}\0latest:${file.latestSha}\0mode:${file.mode}\0`);
    hash.update(`diff:${file.diff.length}\0${file.diff}\0`);
  }
  return `${LEARN_KEY_VERSION}:${hash.digest("hex")}`;
}

/**
 * Compute the deterministic content-addressed idempotency key for a candidate's
 * baseline blobs, eligible diffs, and filtered human comments.
 */
export function computeInputsKey(candidate: LearnCandidate, comments: readonly string[]): string {
  const hash = createHash("sha256");
  const sortedFiles = [...candidate.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sortedFiles) {
    hash.update(`file:${file.path}\0`);
    hash.update(`baseline:${file.baselineBlob.length}\0${file.baselineBlob}\0`);
    hash.update(`diff:${file.diff.length}\0${file.diff}\0`);
  }
  for (const comment of comments) {
    hash.update(`comment:${comment.length}\0${comment}\0`);
  }
  return `${LEARN_KEY_VERSION}:${hash.digest("hex")}`;
}

export interface AlreadyHandledOptions {
  host: GitHost;
  repoPath: string;
  /** Git ref to check for merged `Inputs-SHA:` trailers (e.g. `"origin/main"`). */
  ref: string;
  branch: string;
  key: string;
  /** Optional pre-fetched PR list for `branch` to avoid duplicate `listPrsByBranch` calls. */
  branchPrs?: readonly BranchPrSummary[];
}

/**
 * True when `key` is already recorded in a merged `Inputs-SHA:` commit trailer
 * on `ref`. Local-only fallback used after forge checks succeed (or during
 * offline `--dry-run` inspections).
 */
export async function isAlreadyHandledInGit(
  repoPath: string,
  ref: string,
  key: string,
): Promise<boolean> {
  const gitRes = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "log",
    "-1",
    "--format=%H",
    ref,
    "--grep",
    `Inputs-SHA: ${key}`,
  ]);
  return gitRes.exitCode === 0 && !gitRes.timedOut && gitRes.stdout.trim().length > 0;
}

/**
 * True when `key` is already reflected in any PR (open, closed, or merged) for
 * `branch` or in a merged commit trailer on `ref`. GitHub and git history are
 * the source of truth, so local state loss never causes duplicate learn PRs.
 *
 * Propagates forge errors from `listPrsByBranch` so callers can defer rather
 * than risking duplicate PRs during transient GitHub outages.
 */
export async function isAlreadyHandled(options: AlreadyHandledOptions): Promise<boolean> {
  const markers = [
    `${LEARN_INPUTS_MARKER_PREFIX}: ${options.key}`,
    `${LEGACY_IMPROVE_MARKER_PREFIX}: ${options.key}`,
  ];

  const prs =
    options.branchPrs ??
    (options.host.listPrsByBranch !== undefined
      ? await options.host.listPrsByBranch(options.branch)
      : undefined);
  if (prs !== undefined) {
    for (const pr of prs) {
      if (pr.body === undefined) continue;
      if (markers.some((marker) => pr.body?.includes(marker))) {
        return true;
      }
    }
  }

  return isAlreadyHandledInGit(options.repoPath, options.ref, options.key);
}

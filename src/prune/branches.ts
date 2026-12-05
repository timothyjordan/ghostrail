import { spawnCollect } from "../backend/proc.js";
import type { BranchPrSummary, GitHost } from "../publish/githost.js";

/** Result of a single git invocation used by branch pruning. */
export interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs `git` with the given args in the target repository. */
export type GitRunner = (args: readonly string[]) => Promise<GitCommandResult>;

/** Why a candidate factory branch was kept instead of deleted. */
export type PruneSkipReason =
  | "base-branch"
  | "checked-out"
  | "open-pr"
  | "no-pr"
  | "closed-unmerged"
  | "within-retention"
  | "unmerged-commits";

export interface PrunedBranch {
  branch: string;
  prNumber: number;
  prState: "merged" | "closed";
}

export interface SkippedBranch {
  branch: string;
  reason: PruneSkipReason;
  detail?: string;
}

export interface PruneError {
  branch: string;
  error: string;
}

export interface PruneReport {
  dryRun: boolean;
  /** Branches deleted during this run (always empty when `dryRun` is true). */
  deleted: PrunedBranch[];
  /** Branches that would be deleted when `dryRun` is true (always empty when `dryRun` is false). */
  wouldDelete: PrunedBranch[];
  /** Factory branches examined and kept, with the safety rule that kept each one. */
  skipped: SkippedBranch[];
  /** Host lookup or `git branch -D` failures that prevented pruning. */
  errors: PruneError[];
}

/** Default `--limit` passed to `GitHost.listAllPrs` during batched branch pruning. */
export const PRUNE_BATCH_LIMIT = 200;

export interface PruneBranchesOptions {
  repoPath: string;
  baseBranch: string;
  branchPrefix: string;
  host: Pick<GitHost, "listAllPrs" | "listPrsByBranch">;
  /** List what would be deleted without deleting anything. */
  dryRun?: boolean;
  /** Also prune branches whose PR was closed without merging (default: false). */
  includeClosed?: boolean;
  /** Grace period (ms) after merge before deleting a merged branch (default: 0). */
  retainMergedMs?: number;
  /** Batch size for `host.listAllPrs`; fallback per-branch lookup only runs if the batch hits this cap. */
  batchLimit?: number;
  /** Clock override for deterministic testing. */
  now?: number;
  /** Injectable git runner for tests; defaults to real `git` in `repoPath`. */
  git?: GitRunner;
}

/** Local branch entry parsed from `git for-each-ref`. */
export interface LocalBranch {
  name: string;
  sha: string;
}

/** Normalize a configured branch prefix so matching stays inside `<prefix>/`. */
export function normalizeBranchPrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/\/+$/, "");
  return trimmed.length === 0 ? "" : `${trimmed}/`;
}

/** Parse `git for-each-ref --format=%(refname:short)%09%(objectname) refs/heads`. */
export function parseLocalBranches(stdout: string): LocalBranch[] {
  const branches: LocalBranch[] = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const name = line.slice(0, tab).trim();
    const sha = line.slice(tab + 1).trim();
    if (name.length > 0 && sha.length > 0) {
      branches.push({ name, sha });
    }
  }
  return branches;
}

/** Parse `git worktree list --porcelain` and return the set of checked-out local branch names. */
export function parseWorktreeBranches(stdout: string): Set<string> {
  const checkedOut = new Set<string>();
  const prefix = "branch refs/heads/";
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith(prefix)) {
      const name = line.slice(prefix.length).trim();
      if (name.length > 0) checkedOut.add(name);
    }
  }
  return checkedOut;
}

/** Default git runner executing `git` in `repoPath`. */
export function repoGitRunner(repoPath: string): GitRunner {
  return async (args) => {
    const res = await spawnCollect(["git", ...args], { cwd: repoPath });
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
  };
}

/** Pick the most recent PR in a list (preferring latest mergedAt, then highest PR number). */
function pickLatestPr(prs: readonly BranchPrSummary[]): BranchPrSummary | undefined {
  if (prs.length === 0) return undefined;
  return [...prs].sort((a, b) => {
    const aTime = a.mergedAt !== undefined ? Date.parse(a.mergedAt) : Number.NaN;
    const bTime = b.mergedAt !== undefined ? Date.parse(b.mergedAt) : Number.NaN;
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
      return bTime - aTime;
    }
    return b.number - a.number;
  })[0];
}

/**
 * Prune local factory branches whose pull request has merged (or, with
 * `includeClosed`, closed without merging).
 *
 * Safety rules enforced in order:
 * 1. Only branches under `<branchPrefix>/` are examined.
 * 2. Never delete `baseBranch`.
 * 3. Never delete a branch checked out in any worktree.
 * 4. Never delete a branch with an open PR.
 * 5. Never delete a closed-unmerged PR's branch unless `includeClosed` is true.
 * 6. Respect `retainMergedMs` grace period after `mergedAt`.
 * 7. For merged PRs, verify no extra commits were pushed after the merge
 *    (either local tip matches the merged PR's `headSha`, or local tip is an
 *    ancestor of `baseBranch`).
 */
export async function pruneFactoryBranches(options: PruneBranchesOptions): Promise<PruneReport> {
  const dryRun = options.dryRun === true;
  const includeClosed = options.includeClosed === true;
  const retainMergedMs = Math.max(0, options.retainMergedMs ?? 0);
  const now = options.now ?? Date.now();
  const git = options.git ?? repoGitRunner(options.repoPath);

  const report: PruneReport = {
    dryRun,
    deleted: [],
    wouldDelete: [],
    skipped: [],
    errors: [],
  };

  const prefix = normalizeBranchPrefix(options.branchPrefix);
  if (
    prefix.length === 0 ||
    (options.host.listAllPrs === undefined && options.host.listPrsByBranch === undefined)
  ) {
    return report;
  }

  const refsRes = await git([
    "for-each-ref",
    "--format=%(refname:short)\t%(objectname)",
    "refs/heads",
  ]);
  if (refsRes.exitCode !== 0) {
    throw new Error(
      `git for-each-ref failed: ${refsRes.stderr.trim() || refsRes.stdout.trim() || `exit ${refsRes.exitCode}`}`,
    );
  }
  const candidates = parseLocalBranches(refsRes.stdout).filter((b) => b.name.startsWith(prefix));
  if (candidates.length === 0) return report;

  const wtRes = await git(["worktree", "list", "--porcelain"]);
  const checkedOut = wtRes.exitCode === 0 ? parseWorktreeBranches(wtRes.stdout) : new Set<string>();
  // Also guard current HEAD in case `worktree list` is unavailable or returns empty.
  const headRes = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (headRes.exitCode === 0) {
    const current = headRes.stdout.trim();
    if (current.length > 0) checkedOut.add(current);
  }

  // Filter out local-only skips before hitting the forge so a repo whose only
  // factory branches are checked out makes zero network calls.
  const eligibleForLookup: LocalBranch[] = [];
  for (const branch of candidates) {
    if (branch.name === options.baseBranch) {
      report.skipped.push({ branch: branch.name, reason: "base-branch" });
      continue;
    }
    if (checkedOut.has(branch.name)) {
      report.skipped.push({ branch: branch.name, reason: "checked-out" });
      continue;
    }
    eligibleForLookup.push(branch);
  }
  if (eligibleForLookup.length === 0) return report;

  // Fetch all PRs in one batched request when the host supports it so pruning
  // stays O(1) API calls regardless of how many branches exist. Only fall back
  // to per-branch lookups when the batch hit `batchLimit` (meaning older PRs
  // may have been truncated); otherwise a missing branch has no PR and costs
  // zero extra calls.
  const batchLimit = Math.max(1, options.batchLimit ?? PRUNE_BATCH_LIMIT);
  let prsByBranch: Map<string, BranchPrSummary[]> | undefined;
  let batchTruncated = false;
  if (options.host.listAllPrs !== undefined) {
    try {
      const allPrs = await options.host.listAllPrs(batchLimit);
      batchTruncated = allPrs.length >= batchLimit;
      prsByBranch = new Map();
      for (const pr of allPrs) {
        const list = prsByBranch.get(pr.headBranch);
        if (list === undefined) {
          prsByBranch.set(pr.headBranch, [pr]);
        } else {
          list.push(pr);
        }
      }
    } catch (error) {
      report.errors.push({
        branch: "*",
        error: error instanceof Error ? error.message : String(error),
      });
      return report;
    }
  }

  for (const branch of eligibleForLookup) {
    let prs: BranchPrSummary[];
    if (prsByBranch !== undefined) {
      const batched = prsByBranch.get(branch.name);
      if (batched !== undefined) {
        prs = batched;
      } else if (batchTruncated && options.host.listPrsByBranch !== undefined) {
        try {
          prs = await options.host.listPrsByBranch(branch.name);
        } catch (error) {
          report.errors.push({
            branch: branch.name,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
      } else {
        prs = [];
      }
    } else if (options.host.listPrsByBranch !== undefined) {
      try {
        prs = await options.host.listPrsByBranch(branch.name);
      } catch (error) {
        report.errors.push({
          branch: branch.name,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    } else {
      prs = [];
    }

    if (prs.some((pr) => pr.state === "open")) {
      report.skipped.push({ branch: branch.name, reason: "open-pr" });
      continue;
    }
    if (prs.length === 0) {
      report.skipped.push({ branch: branch.name, reason: "no-pr" });
      continue;
    }

    const mergedPr = pickLatestPr(prs.filter((pr) => pr.state === "merged"));
    const closedPr = pickLatestPr(prs.filter((pr) => pr.state === "closed"));

    let targetPr: BranchPrSummary | undefined;
    let targetState: "merged" | "closed";
    if (mergedPr !== undefined) {
      targetPr = mergedPr;
      targetState = "merged";
    } else if (closedPr !== undefined) {
      if (!includeClosed) {
        report.skipped.push({ branch: branch.name, reason: "closed-unmerged" });
        continue;
      }
      targetPr = closedPr;
      targetState = "closed";
    } else {
      report.skipped.push({ branch: branch.name, reason: "no-pr" });
      continue;
    }

    if (targetState === "merged" && retainMergedMs > 0 && targetPr.mergedAt !== undefined) {
      const mergedMs = Date.parse(targetPr.mergedAt);
      if (Number.isFinite(mergedMs) && now - mergedMs < retainMergedMs) {
        report.skipped.push({ branch: branch.name, reason: "within-retention" });
        continue;
      }
    }

    // Backstop against commits pushed to the local branch after the PR merged.
    // A squash merge rewrites the commit SHA, so reachability alone is not enough:
    // if the local tip matches the merged PR's headSha, the branch holds nothing
    // beyond what was merged; otherwise fall back to ancestor reachability.
    if (targetState === "merged") {
      const matchesMergedHead =
        targetPr.headSha !== undefined &&
        targetPr.headSha.toLowerCase() === branch.sha.toLowerCase();
      if (!matchesMergedHead) {
        const ancRes = await git(["merge-base", "--is-ancestor", branch.sha, options.baseBranch]);
        if (ancRes.exitCode !== 0) {
          report.skipped.push({ branch: branch.name, reason: "unmerged-commits" });
          continue;
        }
      }
    }

    const entry: PrunedBranch = {
      branch: branch.name,
      prNumber: targetPr.number,
      prState: targetState,
    };

    if (dryRun) {
      report.wouldDelete.push(entry);
      continue;
    }

    const delRes = await git(["branch", "-D", branch.name]);
    if (delRes.exitCode !== 0) {
      report.errors.push({
        branch: branch.name,
        error:
          delRes.stderr.trim() || delRes.stdout.trim() || `git branch -D exited ${delRes.exitCode}`,
      });
      continue;
    }
    report.deleted.push(entry);
  }

  return report;
}

/** Format a human-readable summary of a prune run so deletions are never silent. */
export function formatPruneReport(report: PruneReport): string {
  const lines: string[] = [];
  if (report.dryRun) {
    if (report.wouldDelete.length > 0) {
      lines.push(`dry-run: would delete ${report.wouldDelete.length} branch(es):`);
      for (const item of report.wouldDelete) {
        lines.push(`  - ${item.branch} (PR #${item.prNumber}, ${item.prState})`);
      }
    } else if (report.errors.length === 0) {
      lines.push("dry-run: no factory branches to prune.");
    }
  } else {
    if (report.deleted.length > 0) {
      lines.push(`deleted ${report.deleted.length} branch(es):`);
      for (const item of report.deleted) {
        lines.push(`  - ${item.branch} (PR #${item.prNumber}, ${item.prState})`);
      }
    } else if (report.errors.length === 0) {
      lines.push("no factory branches to prune.");
    }
  }
  for (const err of report.errors) {
    lines.push(
      err.branch === "*" ? `error: ${err.error}` : `error pruning ${err.branch}: ${err.error}`,
    );
  }
  return lines.join("\n");
}

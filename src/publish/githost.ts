import type { WorkItem } from "../loop/ports.js";

/** Hidden marker in bodies ghostrail authors, so the respond pass never acts on its own. */
export const GHOSTRAIL_MARKER = "<!-- ghostrail -->";

/**
 * The factory's scratch directory inside a workspace. The agent writes its
 * result there, the respond pass drops feedback there, and global artifacts are
 * staged there — none of it belongs in the commit.
 */
export const SCRATCH_DIR = ".ghostrail";

/**
 * The git invocations that stage the agent's work: everything in the workspace
 * except the factory's scratch dir. Without the exclusion a bare `git add -A`
 * sweeps `.ghostrail/result.json` (and any staged artifacts) into every factory
 * PR.
 *
 * This is deliberately two commands rather than the one it looks like it should
 * be. `git add -A -- . :(exclude).ghostrail` fails outright in any repo whose
 * `.gitignore` lists the scratch dir: git reads the excluded path as an explicit
 * pathspec, notices it is ignored, prints "The following paths are ignored by
 * one of your .gitignore files" and exits 1. Staging everything and then
 * dropping the scratch dir from the index works whether or not the repo ignores
 * it, and `reset` (rather than `rm --cached`) leaves a scratch path that really
 * is tracked alone instead of staging its deletion.
 */
export function gitStageAllArgs(): string[][] {
  return [
    ["add", "-A", "--", "."],
    ["reset", "-q", "--", SCRATCH_DIR],
  ];
}

/**
 * True when a failed `git push` was rejected because the remote branch holds
 * work the local branch does not, rather than for some unrelated reason (a
 * missing remote, no permission, a broken network).
 *
 * Git words this several ways depending on version and remote, so match the
 * parts that have been stable: the `[rejected]` marker, and the hints git
 * prints for a non-fast-forward and for a stale ref.
 */
export function isNonFastForward(output: string): boolean {
  return (
    /!\s*\[rejected\]/i.test(output) ||
    /non-fast-forward/i.test(output) ||
    /fetch first/i.test(output) ||
    /updates were rejected/i.test(output)
  );
}

export interface PrSpec {
  baseBranch: string;
  headBranch: string;
  title: string;
  body: string;
  labels: readonly string[];
  /** Open as a draft PR (the content-factory default). */
  draft?: boolean;
}

export interface PrRef {
  number: number;
  url: string;
}

/** An open PR as listed by the host. */
export interface OpenPr {
  number: number;
  url: string;
  headBranch: string;
  /** Current remote tip commit SHA on GitHub, when reported by the host. */
  headRefOid?: string;
}

/** A comment on a PR (conversation, inline diff review, or tracker). */
export interface PrComment {
  /** Numeric GitHub REST comment id or tracker comment id, when available. */
  id?: string;
  /** Origin/kind of comment; omitted for legacy conversation comment mocks. */
  kind?: "conversation" | "inline" | "tracker";
  /** For inline review comments: root comment id this comment replies to. */
  inReplyToId?: string;
  /** For tracker comments (e.g. Linear): parent comment id when this is a thread reply. */
  parentId?: string;
  /** For tracker comments (e.g. Linear): true when already resolved. */
  resolved?: boolean;
  /** Login/handle of the comment's author. */
  author: string;
  /** Immutable author identifier (e.g. email or user id from a tracker), when available. */
  authorId?: string;
  body: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
  /** GitHub author association (e.g. "OWNER", "MEMBER", "COLLABORATOR", "NONE"), when available. */
  authorAssociation?: string;
  /** File path for inline PR diff review comments. */
  path?: string;
  /** Line number on the diff for inline PR review comments. */
  line?: number;
  /** Original line number on the diff for inline PR review comments. */
  originalLine?: number;
  /** Diff hunk context around an inline PR review comment. */
  diffHunk?: string;
}

/** One CI check (a GitHub Actions run or a legacy commit status) on a PR's head commit. */
export interface CheckRun {
  name: string;
  /** Lowercased: "queued" | "in_progress" | "completed" | other raw GitHub values. */
  status: string;
  /** Only present once `status` is "completed": "success" | "failure" | "cancelled" | ..., lowercased. */
  conclusion?: string;
  url?: string;
}

/** A formal PR review or automated review comment on a PR. */
export interface PrReviewFinding {
  author: string;
  body: string;
  createdAt: string;
  state?: "changes_requested" | "commented" | "approved";
}

/** A PR's live state and CI checks, for the board's detail view. */
export interface PrStatus {
  state: "open" | "closed" | "merged";
  /** ISO-8601 timestamp, present once merged. */
  mergedAt?: string;
  url: string;
  checks: CheckRun[];
  /** True when the PR is currently a draft. */
  isDraft?: boolean;
}

/** GitHub check conclusions that do not represent a CI failure. */
export const NON_FAILING_CONCLUSIONS: ReadonlySet<string> = new Set([
  "success",
  "skipped",
  "neutral",
]);

/**
 * True when at least one check has concluded with a failing status.
 *
 * The one shared definition of "CI failed": a check still queued or in
 * progress (no `conclusion` yet) never counts on its own, and `success`,
 * `skipped`, and `neutral` conclusions are treated as non-failing.
 */
export function hasFailingCheck(checks: readonly CheckRun[]): boolean {
  return checks.some(
    (check) => check.conclusion !== undefined && !NON_FAILING_CONCLUSIONS.has(check.conclusion),
  );
}

/** A code-hosting provider (GitHub today), abstracted so the flows are testable. */
export interface GitHost {
  openPr(spec: PrSpec): Promise<PrRef>;
  listOpenPrs(label: string): Promise<OpenPr[]>;
  /** The open PR whose head is `headBranch`, or undefined when there is none. */
  findOpenPrByBranch(headBranch: string): Promise<OpenPr | undefined>;
  listComments(prNumber: number): Promise<PrComment[]>;
  /** List inline diff review comments on a PR (paginated). */
  listReviewComments?(prNumber: number): Promise<PrComment[]>;
  postComment(prNumber: number, body: string): Promise<void>;
  /** Reply in-thread to an inline PR review comment (root comment id). */
  replyToReviewComment?(prNumber: number, commentId: string, body: string): Promise<void>;
  /** Add a GitHub reaction (e.g. "rocket") to a conversation or inline review comment. */
  addCommentReaction?(
    commentId: string,
    kind: "conversation" | "inline",
    reaction: string,
  ): Promise<void>;
  /** The PR's live open/closed/merged state and CI checks. */
  getPrStatus(prNumber: number): Promise<PrStatus>;
  /**
   * Merge the pull request as an ordinary merge commit. Only ever called on a
   * PR whose head already carries the base's tip with no unresolved conflicts
   * (the resolve-conflicts-and-merge flow gets it there first); this is the
   * one place ghostrail merges anything, and it only runs because a human
   * asked for that specific PR.
   *
   * `expectedHeadSha`, when given, is the commit the caller just pushed. The
   * host waits until the forge reports that commit as the PR's head before
   * merging: mergeability is computed asynchronously, and asking too soon gets
   * the answer for the *previous* head, which is the state the caller has just
   * finished fixing (TJ-1684).
   */
  mergePr(prNumber: number, expectedHeadSha?: string): Promise<void>;
  /** List formal PR reviews (state, body, author, timestamp) for a PR. */
  listPrReviews?(prNumber: number): Promise<PrReviewFinding[]>;
  /** Convert a draft PR to ready-for-review. Idempotent if already ready. */
  markPrReady?(prNumber: number): Promise<void>;
  /** Request review from one or more GitHub logins on a PR. */
  requestReviewers?(prNumber: number, logins: readonly string[]): Promise<void>;
  /** Update an existing pull request's body text. */
  editPrBody?(prNumber: number, body: string): Promise<void>;
  /** List PRs (open, closed, or merged) whose head is `headBranch`. */
  listPrsByBranch?(headBranch: string): Promise<BranchPrSummary[]>;
  /** List recent PRs across all states in one request (for batched branch pruning). */
  listAllPrs?(limit?: number): Promise<BranchPrSummary[]>;
}

/** Summary of a PR associated with a head branch, used for branch pruning and learn idempotency. */
export interface BranchPrSummary {
  number: number;
  state: "open" | "closed" | "merged";
  headBranch: string;
  /** Head commit SHA reported by the forge for this PR. */
  headSha?: string;
  /** ISO-8601 timestamp when merged, present when `state === "merged"`. */
  mergedAt?: string;
  /** Pull request description body, when fetched. */
  body?: string;
  /** Web URL of the pull request, when fetched. */
  url?: string;
}

/**
 * Extract the PR number and URL from `gh pr create` output, which prints the PR
 * URL (e.g. `https://github.com/owner/repo/pull/42`) on its own line. Throws if
 * no PR URL is present.
 */
export function parsePrUrl(stdout: string): PrRef {
  const match = stdout.match(/https?:\/\/\S+\/pull\/(\d+)/);
  if (match === null || match[1] === undefined) {
    throw new Error(`could not find a PR URL in output: ${stdout.trim()}`);
  }
  return { number: Number(match[1]), url: match[0] };
}

/**
 * Build the git commit message for an item: `<type>: <title> (<id>)`.
 * The type defaults to `fix`.
 */
export function commitMessage(id: string, title: string, type = "fix"): string {
  return `${type}: ${title} (${id})`;
}

export interface PrBodyOptions {
  /** `owner/repo` slug of the pull request's target repository. */
  repoSlug?: string;
}

const GITHUB_ISSUE_ID_RE = /^GH-([1-9]\d*)$/;
const GITHUB_ISSUE_PATH_RE = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/issues\/([1-9]\d*)\/?$/;

function githubClosingLine(item: WorkItem, repoSlug?: string): string | undefined {
  const idMatch = GITHUB_ISSUE_ID_RE.exec(item.id);
  if (idMatch?.[1] === undefined) return undefined;
  const issueNumber = idMatch[1];

  const rawUrl = item.url?.trim();
  if (rawUrl === undefined || rawUrl.length === 0) {
    return `Closes #${issueNumber}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const pathMatch = GITHUB_ISSUE_PATH_RE.exec(parsed.pathname);
  if (pathMatch?.[1] === undefined || pathMatch[2] === undefined || pathMatch[3] === undefined) {
    return undefined;
  }
  if (pathMatch[3] !== issueNumber) return undefined;

  const issueRepoSlug = `${pathMatch[1]}/${pathMatch[2]}`;
  const normalizedTarget = repoSlug?.trim().toLowerCase();
  if (normalizedTarget !== undefined && normalizedTarget === issueRepoSlug.toLowerCase()) {
    return `Closes #${issueNumber}`;
  }
  return `Closes ${issueRepoSlug}#${issueNumber}`;
}

/**
 * Build the PR body: the agent's summary under a heading, an optional test plan
 * under its own, a ruled-off footer linking the tracker item, and the hidden
 * ghostrail marker so the respond pass can recognize its own PRs.
 *
 * The summary is trimmed and otherwise passed through byte for byte. Agents
 * write it as one long paragraph and it is tempting to reflow, but guessing at
 * paragraph breaks would corrupt code fences and lists. Structure comes from
 * the headings around it; the prose itself is the prompt's job.
 */
export function prBody(
  item: WorkItem,
  summary: string,
  testPlan?: string,
  options?: PrBodyOptions,
): string {
  const lines = ["## What changed", "", summary.trim()];

  // Only when there is one: a heading over nothing is worse than no heading.
  const plan = testPlan?.trim();
  if (plan !== undefined && plan.length > 0) {
    lines.push("", "## How to test", "", plan);
  }

  // The rule separates ghostrail's own text from the agent's. Running them
  // together is a good part of what made the old body hard to scan.
  lines.push("", "---", "", `Factory run for ${item.id}.`);
  if (item.url !== undefined && item.url.length > 0) lines.push(item.url);
  const closingLine = githubClosingLine(item, options?.repoSlug);
  if (closingLine !== undefined) lines.push(closingLine);
  lines.push("", GHOSTRAIL_MARKER);
  return lines.join("\n");
}

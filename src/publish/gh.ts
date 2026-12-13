import type {
  BranchPrSummary,
  CheckRun,
  GitHost,
  OpenPr,
  PrComment,
  PrRef,
  PrReviewFinding,
  PrSpec,
  PrStatus,
} from "./githost.js";
import { parsePrUrl } from "./githost.js";

/** Runs `gh` with the given args (in the repo) and resolves its result. */
export type GhRunner = (
  args: readonly string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/**
 * Extract the `owner/repo` slug from a git remote URL, or undefined if it is not
 * a recognizable GitHub remote. Handles the common forms:
 *   - `https://github.com/owner/repo.git`
 *   - `https://github.com/owner/repo`
 *   - `git@github.com:owner/repo.git`
 *   - `ssh://git@github.com/owner/repo.git`
 * The slug lets `gh` target the repo explicitly (`--repo owner/repo`), so PRs can
 * be opened with no local checkout, e.g. after a container pushes the branch.
 */
export function parseRepoSlug(remote: string): string | undefined {
  const trimmed = remote.trim();
  if (trimmed.length === 0) return undefined;
  // scp-like SSH form: git@host:owner/repo(.git)
  const scp = trimmed.match(/^[^@\s]+@[^:\s]+:([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/);
  if (scp?.[1] !== undefined) return scp[1];
  // URL form: https://host/owner/repo(.git) or ssh://git@host/owner/repo(.git)
  const url = trimmed.match(/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  if (url?.[1] !== undefined) return url[1];
  return undefined;
}

/**
 * Color and description ghostrail gives a label it has to create itself. Both
 * are only ever used at creation time: a label the repo already has keeps its
 * own, whatever they are.
 */
export const GHOSTRAIL_LABEL_COLOR = "5319e7";
export const GHOSTRAIL_LABEL_DESCRIPTION = "Opened by the ghostrail factory";

/** Build `gh label create` args for a label ghostrail applies to its own PRs. */
export function ghCreateLabelArgs(label: string): string[] {
  return [
    "label",
    "create",
    label,
    "--color",
    GHOSTRAIL_LABEL_COLOR,
    "--description",
    GHOSTRAIL_LABEL_DESCRIPTION,
  ];
}

/**
 * Build `gh pr merge` args: a plain merge commit, the most conservative of
 * GitHub's three strategies and the one that matches what
 * `resolveConflictsAndMerge` already did locally (merged the base branch into
 * the head branch, rather than rewriting either branch's history).
 */
export function ghMergePrArgs(prNumber: number): string[] {
  return ["pr", "merge", String(prNumber), "--merge"];
}

/**
 * How long to wait for GitHub to report the head we just pushed, and how often
 * to ask. GitHub recomputes a PR's mergeability asynchronously; until it does,
 * it answers with whatever it worked out for the previous head, which for the
 * resolve-conflicts flow is the conflicted state that flow just fixed
 * (TJ-1684). Seconds in practice, so the cap is generous rather than tuned.
 */
export const MERGE_HEAD_TIMEOUT_MS = 60_000;
export const MERGE_HEAD_POLL_MS = 2_000;

/** What `gh pr view --json headRefOid,mergeable` reports, as far as we use it. */
export interface PrHead {
  headRefOid?: string;
  mergeable?: string;
}

/** Parse `gh pr view --json headRefOid,mergeable`, tolerating anything unexpected. */
export function parsePrHead(stdout: string): PrHead {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const headRefOid = record.headRefOid;
    const mergeable = record.mergeable;
    return {
      ...(typeof headRefOid === "string" ? { headRefOid } : {}),
      ...(typeof mergeable === "string" ? { mergeable } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Whether the forge has caught up with `expectedHeadSha`: it reports that exact
 * commit as the PR's head, and has finished working out what merging it would
 * do. `UNKNOWN` is GitHub still computing, which is a different answer from
 * "conflicting" and must not be mistaken for one.
 */
export function hasCaughtUp(head: PrHead, expectedHeadSha: string): boolean {
  return (
    head.headRefOid === expectedHeadSha &&
    typeof head.mergeable === "string" &&
    head.mergeable !== "UNKNOWN"
  );
}

/** Build `gh pr create` args from a PR spec (one `--label` per label, in order). */
export function ghOpenPrArgs(spec: PrSpec): string[] {
  const args = [
    "pr",
    "create",
    "--base",
    spec.baseBranch,
    "--head",
    spec.headBranch,
    "--title",
    spec.title,
    "--body",
    spec.body,
  ];
  if (spec.draft === true) args.push("--draft");
  for (const label of spec.labels) args.push("--label", label);
  return args;
}

/** Parse `gh pr list --json number,url,headRefName,headRefOid` output into open PRs. */
export function parseOpenPrList(stdout: string): OpenPr[] {
  const rows = safeJsonArray(stdout);
  const prs: OpenPr[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const { number, url, headRefName, headRefOid } = record;
    if (typeof number === "number" && typeof url === "string" && typeof headRefName === "string") {
      prs.push({
        number,
        url,
        headBranch: headRefName,
        ...(typeof headRefOid === "string" && headRefOid.length > 0 ? { headRefOid } : {}),
      });
    }
  }
  return prs;
}

/** Parse `gh pr list --state all --json number,state,headRefName,headRefOid,mergedAt` output. */
export function parseBranchPrList(stdout: string): BranchPrSummary[] {
  const rows = safeJsonArray(stdout);
  const prs: BranchPrSummary[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const { number, state, headRefName, headRefOid, mergedAt, body, url } = record;
    if (typeof number !== "number" || typeof headRefName !== "string") continue;
    prs.push({
      number,
      state: normalizePrState(state),
      headBranch: headRefName,
      ...(typeof headRefOid === "string" && headRefOid.length > 0 ? { headSha: headRefOid } : {}),
      ...(typeof mergedAt === "string" && mergedAt.length > 0 ? { mergedAt } : {}),
      ...(typeof body === "string" ? { body } : {}),
      ...(typeof url === "string" && url.length > 0 ? { url } : {}),
    });
  }
  return prs;
}

function extractConversationCommentId(record: Record<string, unknown>): string | undefined {
  if (
    typeof record.databaseId === "number" &&
    Number.isInteger(record.databaseId) &&
    record.databaseId > 0
  ) {
    return String(record.databaseId);
  }
  if (typeof record.id === "number" && Number.isInteger(record.id) && record.id > 0) {
    return String(record.id);
  }
  if (typeof record.id === "string" && /^\d+$/.test(record.id)) {
    return record.id;
  }
  if (typeof record.url === "string") {
    const match = record.url.match(/#issuecomment-(\d+)(?:$|[?#])/);
    if (match?.[1] !== undefined) return match[1];
  }
  return undefined;
}

/** Parse `gh pr view --json comments` output into comments. */
export function parseCommentList(stdout: string): PrComment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const comments = (parsed as { comments?: unknown } | null)?.comments;
  if (!Array.isArray(comments)) return [];

  const result: PrComment[] = [];
  for (const row of comments) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const author = (record.author as { login?: unknown } | undefined)?.login;
    const { body, createdAt, authorAssociation } = record;
    if (typeof author === "string" && typeof body === "string" && typeof createdAt === "string") {
      const id = extractConversationCommentId(record);
      result.push({
        ...(id === undefined ? {} : { id }),
        author,
        body,
        createdAt,
        ...(typeof authorAssociation === "string" ? { authorAssociation } : {}),
      });
    }
  }
  return result;
}

/**
 * Parse JSON arrays from `gh api --paginate`, supporting a single JSON array,
 * a slurped array-of-arrays, or adjacent/newline-separated JSON arrays.
 */
function parsePaginatedJsonArrays(text: string): unknown[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const out: unknown[] = [];
    for (const entry of parsed) {
      if (Array.isArray(entry)) {
        out.push(...entry);
      } else {
        out.push(entry);
      }
    }
    return out;
  } catch {
    // Fall through to split concatenated JSON arrays emitted by `gh api --paginate`.
  }
  const out: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "[") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        try {
          const parsed: unknown = JSON.parse(trimmed.slice(start, i + 1));
          if (Array.isArray(parsed)) out.push(...parsed);
        } catch {
          // ignore malformed page
        }
        start = -1;
      }
    }
  }
  return out;
}

function numericIdString(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return undefined;
}

export interface ReviewSubmissionInfo {
  state?: string;
  submittedAt?: string;
}

function laterTimestamp(a: string, b: string): string {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
    return tb > ta ? b : a;
  }
  return b > a ? b : a;
}

/**
 * Parse `gh api repos/{owner}/{repo}/pulls/{pr}/reviews --paginate` output
 * into a map keyed by numeric review ID.
 */
export function parseReviewSubmissionMap(stdout: string): Map<string, ReviewSubmissionInfo> {
  const rows = parsePaginatedJsonArrays(stdout);
  const map = new Map<string, ReviewSubmissionInfo>();
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const id = numericIdString(record.id);
    if (id === undefined) continue;
    const state = typeof record.state === "string" ? record.state.toUpperCase() : undefined;
    const submittedAt =
      typeof record.submitted_at === "string" && record.submitted_at.length > 0
        ? record.submitted_at
        : undefined;
    map.set(id, {
      ...(state === undefined ? {} : { state }),
      ...(submittedAt === undefined ? {} : { submittedAt }),
    });
  }
  return map;
}

/**
 * Parse `gh api repos/{owner}/{repo}/pulls/{pr}/comments --paginate` output
 * into inline PR comments. When `reviews` is provided, comments belonging to
 * unsubmitted `PENDING` reviews are skipped, and each submitted comment's
 * `createdAt` is normalized to the later of `created_at` and its parent
 * review's `submitted_at` so comments drafted before an earlier watermark are
 * not silently dropped once submitted.
 */
export function parseInlineCommentList(
  stdout: string,
  reviews?: ReadonlyMap<string, ReviewSubmissionInfo>,
): PrComment[] {
  const rows = parsePaginatedJsonArrays(stdout);
  const result: PrComment[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const author = (record.user as { login?: unknown } | null | undefined)?.login;
    const body = record.body;
    const rawCreatedAt = record.created_at;
    if (
      typeof author !== "string" ||
      typeof body !== "string" ||
      typeof rawCreatedAt !== "string"
    ) {
      continue;
    }
    const reviewId = numericIdString(record.pull_request_review_id);
    let createdAt = rawCreatedAt;
    if (reviews !== undefined && reviewId !== undefined) {
      const review = reviews.get(reviewId);
      if (review?.state === "PENDING") {
        continue;
      }
      if (review?.submittedAt !== undefined) {
        createdAt = laterTimestamp(rawCreatedAt, review.submittedAt);
      }
    }
    const id = numericIdString(record.id);
    const inReplyToId = numericIdString(record.in_reply_to_id);
    const authorAssociation =
      typeof record.author_association === "string" ? record.author_association : undefined;
    const path =
      typeof record.path === "string" && record.path.length > 0 ? record.path : undefined;
    const line =
      typeof record.line === "number" && Number.isInteger(record.line) && record.line > 0
        ? record.line
        : undefined;
    const originalLine =
      typeof record.original_line === "number" &&
      Number.isInteger(record.original_line) &&
      record.original_line > 0
        ? record.original_line
        : undefined;
    const diffHunk =
      typeof record.diff_hunk === "string" && record.diff_hunk.length > 0
        ? record.diff_hunk
        : undefined;
    result.push({
      ...(id === undefined ? {} : { id }),
      kind: "inline",
      ...(inReplyToId === undefined ? {} : { inReplyToId }),
      author,
      body,
      createdAt,
      ...(authorAssociation === undefined ? {} : { authorAssociation }),
      ...(path === undefined ? {} : { path }),
      ...(line === undefined ? {} : { line }),
      ...(originalLine === undefined ? {} : { originalLine }),
      ...(diffHunk === undefined ? {} : { diffHunk }),
    });
  }
  return result;
}

/** Map GitHub's PR state (`OPEN`/`CLOSED`/`MERGED`) to the lowercase form the board uses. */
function normalizePrState(value: unknown): PrStatus["state"] {
  if (value === "CLOSED") return "closed";
  if (value === "MERGED") return "merged";
  return "open";
}

/** One entry of `gh`'s `statusCheckRollup`, as a GitHub Actions check run or a legacy commit status. */
function parseCheckRun(row: unknown): CheckRun | undefined {
  if (row === null || typeof row !== "object") return undefined;
  const record = row as Record<string, unknown>;

  if (typeof record.name === "string" && typeof record.status === "string") {
    const conclusion = typeof record.conclusion === "string" ? record.conclusion : "";
    return {
      name: record.name,
      status: record.status.toLowerCase(),
      ...(conclusion.length > 0 ? { conclusion: conclusion.toLowerCase() } : {}),
      ...(typeof record.detailsUrl === "string" ? { url: record.detailsUrl } : {}),
    };
  }

  if (typeof record.context === "string" && typeof record.state === "string") {
    const pending = record.state.toUpperCase() === "PENDING";
    return {
      name: record.context,
      status: pending ? "in_progress" : "completed",
      ...(pending ? {} : { conclusion: record.state.toLowerCase() }),
      ...(typeof record.targetUrl === "string" ? { url: record.targetUrl } : {}),
    };
  }

  return undefined;
}

/** Parse `gh pr view --json reviews` output into formal PR reviews. */
export function parsePrReviewList(stdout: string): PrReviewFinding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const reviews = (parsed as { reviews?: unknown } | null)?.reviews;
  if (!Array.isArray(reviews)) return [];

  const result: PrReviewFinding[] = [];
  for (const row of reviews) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const author = (record.author as { login?: unknown } | undefined)?.login;
    const body = typeof record.body === "string" ? record.body : "";
    const createdAt =
      typeof record.submittedAt === "string"
        ? record.submittedAt
        : typeof record.createdAt === "string"
          ? record.createdAt
          : undefined;
    if (typeof author !== "string" || createdAt === undefined) continue;
    const rawState = typeof record.state === "string" ? record.state.toUpperCase() : "";
    let state: PrReviewFinding["state"];
    if (rawState === "CHANGES_REQUESTED") state = "changes_requested";
    else if (rawState === "APPROVED") state = "approved";
    else if (rawState === "COMMENTED") state = "commented";
    result.push({
      author,
      body,
      createdAt,
      ...(state === undefined ? {} : { state }),
    });
  }
  return result;
}

/** Parse `gh pr view --json state,mergedAt,url,statusCheckRollup,isDraft` output into a {@link PrStatus}. */
export function parsePrStatus(stdout: string): PrStatus {
  const parsed = JSON.parse(stdout) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`expected a JSON object from gh pr view, got: ${stdout.trim()}`);
  }
  const record = parsed as Record<string, unknown>;
  const rollup = Array.isArray(record.statusCheckRollup) ? record.statusCheckRollup : [];

  return {
    state: normalizePrState(record.state),
    ...(typeof record.mergedAt === "string" ? { mergedAt: record.mergedAt } : {}),
    url: typeof record.url === "string" ? record.url : "",
    checks: rollup.map(parseCheckRun).filter((check): check is CheckRun => check !== undefined),
    ...(typeof record.isDraft === "boolean" ? { isDraft: record.isDraft } : {}),
  };
}

function safeJsonArray(text: string): unknown[] {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** The GitHub implementation of {@link GitHost} over the `gh` CLI. */
export class GhHost implements GitHost {
  private readonly run: GhRunner;
  private readonly repoSlug?: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  /**
   * @param run The `gh` runner.
   * @param repoSlug Optional `owner/repo`. When set, every `gh` invocation is
   * scoped to it with `--repo`, so commands resolve the target repo from the
   * GitHub API rather than a local checkout. Required for the fully-ephemeral
   * flow, where the host has no clone.
   * @param clock Injected only so the merge wait (TJ-1684) can be tested
   * without real time passing.
   */
  constructor(
    run: GhRunner,
    repoSlug?: string,
    clock: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
  ) {
    this.run = run;
    this.repoSlug = repoSlug;
    this.sleep = clock.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.now = clock.now ?? (() => Date.now());
  }

  async openPr(spec: PrSpec): Promise<PrRef> {
    for (const label of spec.labels) await this.ensureLabel(label);
    const result = await this.exec(ghOpenPrArgs(spec));
    return parsePrUrl(result.stdout);
  }

  /**
   * Create `label` when the repo does not have it yet.
   *
   * A GitHub label is a per-repo object, and `gh pr create --label` refuses a
   * name the repo has never seen. Without this, a run that has already done all
   * its work (agent, gate, commit, push) throws the PR away at the last step
   * over a label the operator was never told to create. The label is not
   * decoration either: the respond pass finds factory PRs by listing on it, so
   * dropping it and opening the PR anyway would leave a PR nothing ever
   * revisits.
   *
   * Never `--force`, so a label the repo already uses keeps its own color and
   * description. From the second run on, this call simply fails with "already
   * exists", which is the expected outcome and not an error; a concurrent run
   * that created it first lands there too.
   *
   * Its exit code is deliberately ignored. `gh pr create` is the authority on
   * whether the PR can be opened, and it reports the real problem (a token that
   * cannot write labels, say) in its own words. Throwing here would replace
   * that with a worse message, and would newly fail runs where the label
   * already exists but creating it was not permitted.
   */
  private async ensureLabel(label: string): Promise<void> {
    const args = ghCreateLabelArgs(label);
    const scoped = this.repoSlug === undefined ? args : [...args, "--repo", this.repoSlug];
    await this.run(scoped);
  }

  async listOpenPrs(label: string): Promise<OpenPr[]> {
    const result = await this.exec([
      "pr",
      "list",
      "--label",
      label,
      "--state",
      "open",
      "--json",
      "number,url,headRefName,headRefOid",
    ]);
    return parseOpenPrList(result.stdout);
  }

  async findOpenPrByBranch(headBranch: string): Promise<OpenPr | undefined> {
    const result = await this.exec([
      "pr",
      "list",
      "--head",
      headBranch,
      "--state",
      "open",
      "--json",
      "number,url,headRefName,headRefOid",
    ]);
    return parseOpenPrList(result.stdout)[0];
  }

  async listComments(prNumber: number): Promise<PrComment[]> {
    const result = await this.exec(["pr", "view", String(prNumber), "--json", "comments"]);
    return parseCommentList(result.stdout);
  }

  async listReviewComments(prNumber: number): Promise<PrComment[]> {
    const result = await this.execApi([
      `${this.apiRepoPath()}/pulls/${prNumber}/comments`,
      "--paginate",
    ]);
    const rawRows = parsePaginatedJsonArrays(result.stdout);
    const hasReviewRefs = rawRows.some(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        numericIdString((row as Record<string, unknown>).pull_request_review_id) !== undefined,
    );
    let reviews: Map<string, ReviewSubmissionInfo> | undefined;
    if (hasReviewRefs) {
      try {
        const reviewsResult = await this.execApi([
          `${this.apiRepoPath()}/pulls/${prNumber}/reviews`,
          "--paginate",
        ]);
        reviews = parseReviewSubmissionMap(reviewsResult.stdout);
      } catch {
        // Best-effort: fall back to comment created_at if /reviews fails.
      }
    }
    return parseInlineCommentList(result.stdout, reviews);
  }

  async postComment(prNumber: number, body: string): Promise<void> {
    await this.exec(["pr", "comment", String(prNumber), "--body", body]);
  }

  async replyToReviewComment(prNumber: number, commentId: string, body: string): Promise<void> {
    if (!/^\d+$/.test(commentId)) {
      throw new Error(`invalid GitHub review comment id: ${JSON.stringify(commentId)}`);
    }
    await this.execApi([
      `${this.apiRepoPath()}/pulls/${prNumber}/comments/${commentId}/replies`,
      "-X",
      "POST",
      "-f",
      `body=${body}`,
    ]);
  }

  async addCommentReaction(
    commentId: string,
    kind: "conversation" | "inline",
    reaction: string,
  ): Promise<void> {
    if (!/^\d+$/.test(commentId)) {
      throw new Error(`invalid GitHub comment id: ${JSON.stringify(commentId)}`);
    }
    if (!/^[a-z0-9_+-]+$/i.test(reaction)) {
      throw new Error(`invalid GitHub reaction: ${JSON.stringify(reaction)}`);
    }
    const segment = kind === "inline" ? "pulls" : "issues";
    await this.execApi([
      `${this.apiRepoPath()}/${segment}/comments/${commentId}/reactions`,
      "-X",
      "POST",
      "-f",
      `content=${reaction}`,
    ]);
  }

  async getPrStatus(prNumber: number): Promise<PrStatus> {
    const result = await this.exec([
      "pr",
      "view",
      String(prNumber),
      "--json",
      "state,mergedAt,url,statusCheckRollup,isDraft",
    ]);
    return parsePrStatus(result.stdout);
  }

  async mergePr(prNumber: number, expectedHeadSha?: string): Promise<void> {
    if (expectedHeadSha !== undefined) await this.waitForHead(prNumber, expectedHeadSha);
    await this.exec(ghMergePrArgs(prNumber));
  }

  async listPrReviews(prNumber: number): Promise<PrReviewFinding[]> {
    const result = await this.exec(["pr", "view", String(prNumber), "--json", "reviews"]);
    return parsePrReviewList(result.stdout);
  }

  async markPrReady(prNumber: number): Promise<void> {
    const args = ["pr", "ready", String(prNumber)];
    const scoped = this.repoSlug === undefined ? args : [...args, "--repo", this.repoSlug];
    const result = await this.run(scoped);
    if (result.exitCode === 0) return;
    const output = `${result.stderr}\n${result.stdout}`;
    if (/already.*ready|not a draft/i.test(output)) return;
    throw new Error(`gh ${scoped.join(" ")} failed: ${output.trim()}`);
  }

  async requestReviewers(prNumber: number, logins: readonly string[]): Promise<void> {
    const cleaned = logins.map((l) => l.trim()).filter((l) => l.length > 0);
    if (cleaned.length === 0) return;
    await this.exec(["pr", "edit", String(prNumber), "--add-reviewer", cleaned.join(",")]);
  }

  async editPrBody(prNumber: number, body: string): Promise<void> {
    await this.exec(["pr", "edit", String(prNumber), "--body", body]);
  }

  async listPrsByBranch(headBranch: string): Promise<BranchPrSummary[]> {
    const result = await this.exec([
      "pr",
      "list",
      "--head",
      headBranch,
      "--state",
      "all",
      "--json",
      "number,state,headRefName,headRefOid,mergedAt,body,url",
    ]);
    return parseBranchPrList(result.stdout);
  }

  async listAllPrs(limit = 200): Promise<BranchPrSummary[]> {
    const result = await this.exec([
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      String(limit),
      "--json",
      "number,state,headRefName,headRefOid,mergedAt",
    ]);
    return parseBranchPrList(result.stdout);
  }

  /**
   * Block until GitHub reports `expectedHeadSha` as the PR's head with a
   * settled mergeability, or the timeout runs out.
   *
   * A timeout does not throw. Everything this guards against is GitHub being
   * slow, and the merge that follows reports its own failure perfectly well;
   * refusing to even attempt it would turn a slow answer into a worse outcome
   * than the bug this fixes. A read that fails is treated the same way: keep
   * waiting, then merge and let the merge speak.
   */
  private async waitForHead(prNumber: number, expectedHeadSha: string): Promise<void> {
    const deadline = this.now() + MERGE_HEAD_TIMEOUT_MS;
    for (;;) {
      let head: PrHead = {};
      try {
        const result = await this.exec([
          "pr",
          "view",
          String(prNumber),
          "--json",
          "headRefOid,mergeable",
        ]);
        head = parsePrHead(result.stdout);
      } catch {
        // A failed read is not an answer. Fall through to the deadline check.
      }
      if (hasCaughtUp(head, expectedHeadSha)) return;
      if (this.now() >= deadline) return;
      await this.sleep(MERGE_HEAD_POLL_MS);
    }
  }

  private apiRepoPath(): string {
    return this.repoSlug === undefined ? "repos/{owner}/{repo}" : `repos/${this.repoSlug}`;
  }

  private async execApi(args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    const full = ["api", ...args];
    const result = await this.run(full);
    if (result.exitCode !== 0) {
      throw new Error(
        `gh ${full.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
    return result;
  }

  private async exec(args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    const scoped = this.repoSlug === undefined ? args : [...args, "--repo", this.repoSlug];
    const result = await this.run(scoped);
    if (result.exitCode !== 0) {
      throw new Error(
        `gh ${scoped.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
    return result;
  }
}

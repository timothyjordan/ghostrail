import type { EligibleFilter } from "../config/schema.js";
import {
  type Comment,
  type Source,
  SubIssueLimitError,
  type SubIssueSpec,
  type TriageSource,
  type WorkItem,
} from "../loop/ports.js";
import { isCycleChild, issueText, parseRecurrence } from "../loop/recurrence.js";
import type { GhRunner } from "../publish/gh.js";
import { GHOSTRAIL_MARKER } from "../publish/githost.js";
import {
  type BlockerRef,
  type DependencyChild,
  type DependencyItem,
  type DependencyRoot,
  hasAllLabels,
  hasExcludedLabel,
  resolveEpicDependencies,
} from "./dependencies.js";

/** A GitHub issue as parsed from `gh issue list --json ...` or REST `/issues`. */
export interface GitHubIssueNode {
  number: number;
  /** Numeric GitHub database id, needed by the sub-issues and dependencies REST endpoints. */
  databaseId?: number;
  title: string;
  url?: string;
  body?: string;
  state?: string;
  assignees: string[];
  labels: string[];
  authorAssociation?: string;
  /** Count of child sub-issues reported by `sub_issues_summary.total`. */
  subIssuesTotal?: number;
  /** Count of blocking dependencies reported by `issue_dependencies_summary`. */
  blockedByCount?: number;
  /** API URL of the parent issue when this issue is a sub-issue (`parent_issue_url`). */
  parentIssueUrl?: string;
  /** `owner/repo` slug parsed from `repository_url` or `html_url`, used to detect cross-repo blockers. */
  repoSlug?: string;
}

/** Issue ownership metadata returned by `gh issue view --json author,assignees,labels`. */
export interface GitHubIssueOwnership {
  author?: string;
  assignees: string[];
  labels: string[];
}

export interface GitHubIssuesSourceOptions {
  /** Optional `owner/repo` slug. When omitted, `gh` infers the repo from its cwd. */
  repo?: string;
  eligible: EligibleFilter;
  /** Optional label added on claim and removed on reset, reassign, or decompose. */
  inProgressLabel?: string;
  /** Optional GitHub login to assign when handing a blocked item back to a human. */
  humanAssignee?: string;
  /** Optional labels removed when `markDecomposed` completes on a label-based triage queue. */
  removeLabelsOnDecompose?: readonly string[];
  /** Optional pre-resolved viewer login (skips `gh api user`). */
  viewerLogin?: string;
  maxItems?: number;
  /** Optional warning sink (defaults to stderr). */
  onWarn?: (message: string) => void;
}

interface ResolvedOptions {
  repo?: string;
  eligible: EligibleFilter;
  inProgressLabel?: string;
  humanAssignee?: string;
  removeLabelsOnDecompose: readonly string[];
  maxItems: number;
}

const ISSUES_PER_PAGE = 100;
const MAX_ISSUE_PAGES = 10;

/**
 * Hidden marker included when `reassignToHuman` strips eligible queue labels on a
 * label-only or unowned queue, so `fetchBlockers` still treats that handed-back
 * issue as in scope without conflating it with generic failed-run comments.
 */
export const GHOSTRAIL_HANDBACK_MARKER = "<!-- ghostrail:handback -->";

function defaultWarn(message: string): void {
  process.stderr.write(`[warn] ${message}\n`);
}

/** Format a GitHub issue number as a ghostrail work item id (e.g. `42` -> `"GH-42"`). */
export function formatIssueId(issueNumber: number): string {
  return `GH-${issueNumber}`;
}

/**
 * Parse a GitHub issue number from a work item id. Accepts `"GH-42"`, `"gh-42"`,
 * `"#42"`, or `"42"`. Throws when the id does not encode a positive integer.
 */
export function parseIssueNumber(id: string): number {
  const trimmed = id.trim();
  const match = /^(?:GH-|gh-|#)?(\d+)$/.exec(trimmed);
  if (match?.[1] === undefined) {
    throw new Error(`GitHub Issues: invalid issue id "${id}"`);
  }
  const num = Number(match[1]);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`GitHub Issues: invalid issue id "${id}"`);
  }
  return num;
}

/** Map an eligibility state string to a valid `gh issue list --state` value. */
export function normalizeIssueState(state: string | undefined): "open" | "closed" | "all" {
  if (state === undefined) return "open";
  const lower = state.trim().toLowerCase();
  if (lower === "closed") return "closed";
  if (lower === "all") return "all";
  return "open";
}

export const TRUSTED_GITHUB_ASSOCIATIONS: ReadonlySet<string> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

function isTrustedAuthorAssociation(value: unknown): boolean {
  if (typeof value !== "string") return true;
  return TRUSTED_GITHUB_ASSOCIATIONS.has(value.toUpperCase());
}

/** Build `gh issue list` arguments for an eligibility filter. */
export function ghIssueListArgs(eligible: EligibleFilter, maxItems: number): string[] {
  const args = [
    "issue",
    "list",
    "--state",
    normalizeIssueState(eligible.state),
    "--limit",
    String(maxItems),
    "--json",
    "number,title,url,body,assignees,labels",
  ];
  for (const label of eligible.labels) {
    args.push("--label", label);
  }
  if (eligible.assignee === "unassigned") {
    args.push("--search", "no:assignee");
  } else if (eligible.assignee === "me") {
    args.push("--assignee", "@me");
  } else if (eligible.assignee !== undefined) {
    args.push("--assignee", eligible.assignee);
  }
  return args;
}

/** Build the `gh api` endpoint path and query string for listing issues. */
export function ghIssuesApiEndpoint(
  repoPath: string,
  eligible: EligibleFilter,
  page: number,
  perPage: number = ISSUES_PER_PAGE,
  resolvedAssignee?: string,
): string {
  const params = new URLSearchParams();
  params.set("state", normalizeIssueState(eligible.state));
  params.set("per_page", String(perPage));
  params.set("page", String(page));
  if (eligible.labels.length > 0) {
    params.set("labels", eligible.labels.join(","));
  }
  if (eligible.assignee === "unassigned" || eligible.assignee === "none") {
    params.set("assignee", "none");
  } else if (resolvedAssignee !== undefined) {
    params.set("assignee", resolvedAssignee);
  } else if (eligible.assignee !== undefined) {
    params.set("assignee", eligible.assignee);
  }
  return `repos/${repoPath}/issues?${params.toString()}`;
}

function extractLogins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const logins: string[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const login = (entry as { login?: unknown }).login;
    if (typeof login === "string" && login.length > 0) logins.push(login);
  }
  return logins;
}

function extractLabelNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      if (entry.length > 0) names.push(entry);
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const name = (entry as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) names.push(name);
  }
  return names;
}

function parsePositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parseGitHubApiIssue(row: unknown): GitHubIssueNode | undefined {
  if (row === null || typeof row !== "object") return undefined;
  const record = row as Record<string, unknown>;
  // GitHub's REST /issues endpoint includes pull requests; skip them.
  if (record.pull_request !== undefined && record.pull_request !== null) return undefined;
  const { number, title, body } = record;
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    typeof title !== "string"
  ) {
    return undefined;
  }
  const databaseId = parsePositiveInt(record.id);
  const url =
    typeof record.html_url === "string" && record.html_url.length > 0
      ? record.html_url
      : typeof record.url === "string" && record.url.length > 0
        ? record.url
        : undefined;
  const trimmedBody = typeof body === "string" ? body.trim() : "";
  const state =
    typeof record.state === "string" && record.state.trim().length > 0
      ? record.state.trim().toLowerCase()
      : undefined;
  const rawAssociation =
    typeof record.author_association === "string"
      ? record.author_association
      : typeof record.authorAssociation === "string"
        ? record.authorAssociation
        : undefined;
  const authorAssociation =
    rawAssociation !== undefined && rawAssociation.length > 0 ? rawAssociation : undefined;
  const assignees = extractLogins(record.assignees);
  if (assignees.length === 0 && record.assignee !== null && typeof record.assignee === "object") {
    const single = (record.assignee as { login?: unknown }).login;
    if (typeof single === "string" && single.length > 0) assignees.push(single);
  }

  let subIssuesTotal: number | undefined;
  if (record.sub_issues_summary !== null && typeof record.sub_issues_summary === "object") {
    subIssuesTotal = parseNonNegativeInt((record.sub_issues_summary as { total?: unknown }).total);
  }

  let blockedByCount: number | undefined;
  if (
    record.issue_dependencies_summary !== null &&
    typeof record.issue_dependencies_summary === "object"
  ) {
    const depSummary = record.issue_dependencies_summary as {
      blocked_by?: unknown;
      total_blocked_by?: unknown;
    };
    blockedByCount =
      parseNonNegativeInt(depSummary.blocked_by) ??
      parseNonNegativeInt(depSummary.total_blocked_by);
  }

  const parentIssueUrl =
    typeof record.parent_issue_url === "string" && record.parent_issue_url.length > 0
      ? record.parent_issue_url
      : undefined;

  let repoSlug: string | undefined;
  if (typeof record.repository_url === "string") {
    const repoMatch = /\/repos\/([^/]+\/[^/]+)\/?$/.exec(record.repository_url.trim());
    if (repoMatch?.[1] !== undefined) repoSlug = repoMatch[1];
  }
  if (repoSlug === undefined && url !== undefined) {
    const htmlMatch = /\/([^/]+\/[^/]+)\/issues\/\d+(?:[/?#]|$)/.exec(url);
    if (htmlMatch?.[1] !== undefined) repoSlug = htmlMatch[1];
  }

  return {
    number,
    ...(databaseId === undefined ? {} : { databaseId }),
    title,
    ...(url === undefined ? {} : { url }),
    ...(trimmedBody.length > 0 ? { body: trimmedBody } : {}),
    ...(state === undefined ? {} : { state }),
    assignees,
    labels: extractLabelNames(record.labels),
    ...(authorAssociation === undefined ? {} : { authorAssociation }),
    ...(subIssuesTotal === undefined ? {} : { subIssuesTotal }),
    ...(blockedByCount === undefined ? {} : { blockedByCount }),
    ...(parentIssueUrl === undefined ? {} : { parentIssueUrl }),
    ...(repoSlug === undefined ? {} : { repoSlug }),
  };
}

function parseGitHubApiSingleIssue(stdout: string): GitHubIssueNode | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  return parseGitHubApiIssue(parsed);
}

function parseGitHubApiIssuesPage(stdout: string): { rawCount: number; issues: GitHubIssueNode[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { rawCount: 0, issues: [] };
  }
  if (!Array.isArray(parsed)) return { rawCount: 0, issues: [] };
  const issues: GitHubIssueNode[] = [];
  for (const row of parsed) {
    const issue = parseGitHubApiIssue(row);
    if (issue !== undefined) issues.push(issue);
  }
  return { rawCount: parsed.length, issues };
}

/** Parse `gh issue list --json number,title,url,body,assignees,labels` output. */
export function parseGitHubIssues(stdout: string): GitHubIssueNode[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const issues: GitHubIssueNode[] = [];
  for (const row of parsed) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    if (!isTrustedAuthorAssociation(record.authorAssociation)) continue;
    const { number, title, url, body } = record;
    if (
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      number <= 0 ||
      typeof title !== "string"
    ) {
      continue;
    }
    const trimmedBody = typeof body === "string" ? body.trim() : "";
    const authorAssociation =
      typeof record.authorAssociation === "string" && record.authorAssociation.length > 0
        ? record.authorAssociation
        : undefined;
    issues.push({
      number,
      title,
      ...(typeof url === "string" && url.length > 0 ? { url } : {}),
      ...(trimmedBody.length > 0 ? { body: trimmedBody } : {}),
      assignees: extractLogins(record.assignees),
      labels: extractLabelNames(record.labels),
      ...(authorAssociation === undefined ? {} : { authorAssociation }),
    });
  }
  return issues;
}

/** Parse `gh issue view --json comments` output into comments, oldest-first. */
export function parseGitHubComments(stdout: string): Comment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const comments = (parsed as { comments?: unknown } | null)?.comments;
  if (!Array.isArray(comments)) return [];
  const out: Comment[] = [];
  for (const row of comments) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    if (!isTrustedAuthorAssociation(record.authorAssociation)) continue;
    const { body, createdAt } = record;
    if (typeof body !== "string" || typeof createdAt !== "string") continue;
    const author = (record.author as { login?: unknown } | null | undefined)?.login;
    out.push({
      author: typeof author === "string" && author.length > 0 ? author : "unknown",
      body,
      createdAt,
    });
  }
  return out;
}

/** Parse `gh issue view --json author,assignees,labels` output. */
export function parseIssueOwnership(stdout: string): GitHubIssueOwnership {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { assignees: [], labels: [] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { assignees: [], labels: [] };
  }
  const record = parsed as Record<string, unknown>;
  const author = (record.author as { login?: unknown } | null | undefined)?.login;
  return {
    ...(typeof author === "string" && author.length > 0 ? { author } : {}),
    assignees: extractLogins(record.assignees),
    labels: extractLabelNames(record.labels),
  };
}

/** Parse the authenticated user's login from `gh api user --jq .login` or JSON output. */
export function parseViewerLogin(stdout: string): string | undefined {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { login?: unknown };
      return typeof parsed.login === "string" && parsed.login.length > 0 ? parsed.login : undefined;
    } catch {
      return undefined;
    }
  }
  return trimmed;
}

function extractGhErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const sep = raw.indexOf(" failed: ");
  return sep >= 0 ? raw.slice(sep + " failed: ".length) : raw;
}

function isNotFoundOrGoneError(error: unknown): boolean {
  const detail = extractGhErrorDetail(error);
  return /\bHTTP\s*(?:404|410)\b|\b(?:not found|gone)\b/i.test(detail);
}

function isDuplicateDependencyError(error: unknown): boolean {
  const detail = extractGhErrorDetail(error);
  return /already exists|duplicate|already blocked by/i.test(detail);
}

function isSubIssueLimitError(error: unknown): boolean {
  const detail = extractGhErrorDetail(error);
  if (/\brate\s*limit\b/i.test(detail)) return false;
  return /\bHTTP\s*422\b/i.test(detail) && /sub[_ -]?issue|maximum|limit|cannot add/i.test(detail);
}

function resolveGitHubAssigneeForFilter(
  assignees: readonly string[],
  assigneeFilter: string | undefined,
  viewerLogin: string | undefined,
): string | null {
  if (assignees.length === 0) return null;
  if (assigneeFilter === "me" && viewerLogin !== undefined && assignees.includes(viewerLogin)) {
    return viewerLogin;
  }
  if (assigneeFilter !== undefined && assignees.includes(assigneeFilter)) {
    return assigneeFilter;
  }
  return assignees[0] ?? null;
}

/**
 * GitHub Issues implementation of the {@link Source} and {@link TriageSource}
 * ports over the `gh` CLI.
 *
 * Eligible issues are discovered via label, state, and assignee filters,
 * including native GitHub sub-issues (epics) and `blocked_by` dependencies.
 * Claiming assigns the authenticated GitHub user (and optionally adds an
 * in-progress label); reset unassigns the bot to return the issue to the
 * eligible pool; reassignToHuman hands blocked issues back to a prior assignee,
 * a configured human login, or the issue author.
 */
export class GitHubIssuesSource implements Source, TriageSource {
  private readonly run: GhRunner;
  private readonly opts: ResolvedOptions;
  private readonly onWarn: (message: string) => void;
  private viewerLogin?: string;
  private readonly priorAssigneesByIssue = new Map<number, string[]>();
  private readonly databaseIdByNumber = new Map<number, number>();
  private warnedUnsupportedDependencies = false;

  constructor(run: GhRunner, opts: GitHubIssuesSourceOptions) {
    this.run = run;
    this.opts = {
      ...(opts.repo === undefined ? {} : { repo: opts.repo }),
      eligible: opts.eligible,
      ...(opts.inProgressLabel === undefined ? {} : { inProgressLabel: opts.inProgressLabel }),
      ...(opts.humanAssignee === undefined ? {} : { humanAssignee: opts.humanAssignee }),
      removeLabelsOnDecompose: opts.removeLabelsOnDecompose ?? [],
      maxItems: opts.maxItems ?? 50,
    };
    this.onWarn = opts.onWarn ?? defaultWarn;
    if (opts.viewerLogin !== undefined && opts.viewerLogin.length > 0) {
      this.viewerLogin = opts.viewerLogin;
    }
  }

  async listEligible(): Promise<WorkItem[]> {
    if (this.opts.maxItems <= 0) return [];
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    const resolvedAssignee =
      this.opts.eligible.assignee === "me" ? await this.ensureViewer() : undefined;
    const requireUnassigned =
      this.opts.eligible.assignee === "unassigned" || this.opts.eligible.assignee === "none";

    const normalizedEligible: EligibleFilter = {
      labels: this.opts.eligible.labels,
      ...(this.opts.eligible.excludeLabels === undefined
        ? {}
        : { excludeLabels: this.opts.eligible.excludeLabels }),
      ...(normalizeIssueState(this.opts.eligible.state) === "closed" ? { state: "closed" } : {}),
      ...(this.opts.eligible.assignee === undefined
        ? {}
        : {
            assignee:
              this.opts.eligible.assignee === "none" ? "unassigned" : this.opts.eligible.assignee,
          }),
    };

    const parentLabelsCache = new Map<string, string[]>();
    const blockerCommentCache = new Map<number, boolean>();
    const workable: WorkItem[] = [];
    let skippedUntrusted = 0;

    for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
      const endpoint = ghIssuesApiEndpoint(
        repoPath,
        this.opts.eligible,
        page,
        ISSUES_PER_PAGE,
        resolvedAssignee,
      );
      const result = await this.execRaw(["api", endpoint]);
      const { rawCount, issues } = parseGitHubApiIssuesPage(result.stdout);

      for (const issue of issues) {
        if (requireUnassigned && issue.assignees.length > 0) {
          continue;
        }
        if (hasExcludedLabel(issue.labels, this.opts.eligible.excludeLabels)) {
          continue;
        }
        if (this.hasInProgressLabel(issue.labels)) {
          continue;
        }
        if (
          issue.authorAssociation === undefined ||
          !TRUSTED_GITHUB_ASSOCIATIONS.has(issue.authorAssociation.toUpperCase())
        ) {
          skippedUntrusted += 1;
          continue;
        }
        if (isCycleChild({ title: issue.title, description: issue.body })) {
          continue;
        }
        this.rememberDatabaseId(issue);

        const isRecurringParent =
          parseRecurrence(issueText({ title: issue.title, description: issue.body })) !== undefined;
        const hasSubIssues =
          !isRecurringParent && issue.subIssuesTotal !== undefined && issue.subIssuesTotal > 0;
        const hasBlockers = issue.blockedByCount !== undefined && issue.blockedByCount > 0;
        if (!hasSubIssues && !hasBlockers) {
          workable.push(this.toWorkItem(issue));
          if (workable.length >= this.opts.maxItems) break;
          continue;
        }

        const root = await this.buildDependencyRoot(
          issue,
          normalizedEligible,
          resolvedAssignee,
          parentLabelsCache,
          blockerCommentCache,
        );
        if (root === undefined) continue;

        const discovery = resolveEpicDependencies([root], normalizedEligible, resolvedAssignee);
        for (const blocked of discovery.blockedOutOfScope) {
          await this.flagOutOfScopeDependency(blocked.item, blocked.blockerIdentifier);
        }
        for (const item of discovery.workable) {
          workable.push({
            id: item.identifier,
            title: item.title,
            ...(item.url === undefined ? {} : { url: item.url }),
            ...(item.description === undefined ? {} : { description: item.description }),
          });
          if (workable.length >= this.opts.maxItems) break;
        }
        if (workable.length >= this.opts.maxItems) break;
      }

      if (workable.length >= this.opts.maxItems || rawCount < ISSUES_PER_PAGE) {
        break;
      }
    }

    if (skippedUntrusted > 0) {
      const noun = skippedUntrusted === 1 ? "issue" : "issues";
      this.onWarn(
        `GitHub Issues: skipped ${skippedUntrusted} eligible ${noun} with untrusted author_association`,
      );
    }

    return workable.slice(0, this.opts.maxItems);
  }

  private async buildDependencyRoot(
    root: GitHubIssueNode,
    normalizedEligible: EligibleFilter,
    resolvedAssignee: string | undefined,
    parentLabelsCache: Map<string, string[]>,
    blockerCommentCache: Map<number, boolean>,
  ): Promise<DependencyRoot | undefined> {
    const isRecurringParent =
      parseRecurrence(issueText({ title: root.title, description: root.body })) !== undefined;
    const hasSubIssues =
      !isRecurringParent && root.subIssuesTotal !== undefined && root.subIssuesTotal > 0;
    if (hasSubIssues) {
      const subNodes = await this.fetchSubIssues(root.number, root.repoSlug ?? this.opts.repo);
      // An issue with sub-issues is an epic and must never be worked directly,
      // even if every sub-issue was filtered out as untrusted or cross-repo.
      if (subNodes.length === 0) return undefined;

      const children: DependencyChild[] = [];
      for (const child of subNodes) {
        if (this.hasInProgressLabel(child.labels)) {
          continue;
        }
        const isOpen = child.state !== "closed";
        const childRepoSlug = child.repoSlug ?? root.repoSlug ?? this.opts.repo;
        const childBlockers =
          isOpen && child.blockedByCount !== undefined && child.blockedByCount > 0
            ? await this.fetchBlockers(
                child.number,
                parentLabelsCache,
                blockerCommentCache,
                childRepoSlug,
              )
            : [];
        children.push({
          id: String(child.databaseId ?? child.number),
          identifier: formatIssueId(child.number),
          title: child.title,
          ...(child.url === undefined ? {} : { url: child.url }),
          ...(child.body === undefined ? {} : { description: child.body }),
          labels: child.labels,
          stateName: child.state ?? "open",
          stateType: child.state === "closed" ? "completed" : "unstarted",
          assigneeId: resolveGitHubAssigneeForFilter(
            child.assignees,
            normalizedEligible.assignee,
            resolvedAssignee,
          ),
          blockers: childBlockers,
        });
      }
      // An epic whose remaining children are all in progress must still never be worked directly.
      if (children.length === 0) return undefined;
      return {
        id: String(root.databaseId ?? root.number),
        identifier: formatIssueId(root.number),
        title: root.title,
        ...(root.url === undefined ? {} : { url: root.url }),
        ...(root.body === undefined ? {} : { description: root.body }),
        labels: root.labels,
        blockers: [],
        children,
      };
    }

    const rootRepoSlug = root.repoSlug ?? this.opts.repo;
    const rootBlockers =
      root.blockedByCount !== undefined && root.blockedByCount > 0
        ? await this.fetchBlockers(
            root.number,
            parentLabelsCache,
            blockerCommentCache,
            rootRepoSlug,
          )
        : [];
    return {
      id: String(root.databaseId ?? root.number),
      identifier: formatIssueId(root.number),
      title: root.title,
      ...(root.url === undefined ? {} : { url: root.url }),
      ...(root.body === undefined ? {} : { description: root.body }),
      blockers: rootBlockers,
      children: [],
    };
  }

  private async flagOutOfScopeDependency(
    item: DependencyItem,
    blockerIdentifier: string,
  ): Promise<void> {
    const workItem: WorkItem = {
      id: item.identifier,
      title: item.title,
      ...(item.url === undefined ? {} : { url: item.url }),
      ...(item.description === undefined ? {} : { description: item.description }),
    };
    const notice = `This issue depends on ${blockerIdentifier}, which is outside the factory's scope`;
    // Unlike Linear (where claiming changes workflow state), GitHub issues stay
    // open after reassignToHuman. Skip re-escalating when ghostrail has already
    // posted a marked out-of-scope notice for this blocker so label-only or
    // unassigned bot-authored queues never loop on every tick.
    const existingComments = await this.listComments(workItem);
    if (
      existingComments.some((c) => c.body.includes(GHOSTRAIL_MARKER) && c.body.includes(notice))
    ) {
      return;
    }
    if (!(await this.claim(workItem))) return;
    await this.comment(
      workItem,
      `${notice} (not tagged for this factory, and not a sub-issue of a tagged epic). A human needs to resolve the dependency before the factory can pick this up.`,
    );
    await this.reassignToHuman(workItem);
  }

  async claim(item: WorkItem): Promise<boolean> {
    const issueNumber = parseIssueNumber(item.id);
    const viewer = await this.ensureViewer();
    const ownership = await this.viewIssueOwnership(issueNumber);

    if (
      (this.opts.eligible.assignee === "unassigned" || this.opts.eligible.assignee === "none") &&
      ownership.assignees.length > 0
    ) {
      return false;
    }
    const viewerLower = viewer.toLowerCase();
    if (
      this.opts.eligible.assignee !== "me" &&
      ownership.assignees.some((login) => login.toLowerCase() === viewerLower)
    ) {
      return false;
    }
    if (this.hasInProgressLabel(ownership.labels)) {
      return false;
    }

    const priorHumans = ownership.assignees.filter((login) => login.toLowerCase() !== viewerLower);
    if (priorHumans.length > 0) {
      this.priorAssigneesByIssue.set(issueNumber, priorHumans);
    }

    const editArgs = ["issue", "edit", String(issueNumber), "--add-assignee", viewer];
    if (this.opts.inProgressLabel !== undefined) {
      editArgs.push("--add-label", this.opts.inProgressLabel);
    }
    await this.execRepo(editArgs);
    return true;
  }

  async comment(item: WorkItem, body: string): Promise<void> {
    const issueNumber = parseIssueNumber(item.id);
    // Carry the marker so the respond pass never treats the bot's own comments
    // as human feedback to act on.
    await this.execRepo([
      "issue",
      "comment",
      String(issueNumber),
      "--body",
      `${body}\n\n${GHOSTRAIL_MARKER}`,
    ]);
  }

  async listComments(item: WorkItem): Promise<Comment[]> {
    const issueNumber = parseIssueNumber(item.id);
    const result = await this.execRepo([
      "issue",
      "view",
      String(issueNumber),
      "--json",
      "comments",
    ]);
    return parseGitHubComments(result.stdout);
  }

  async reassignToHuman(item: WorkItem): Promise<void> {
    const issueNumber = parseIssueNumber(item.id);
    const viewer = await this.ensureViewer();
    const viewerLower = viewer.toLowerCase();

    let target = this.opts.humanAssignee;
    if (target === undefined) {
      const prior = this.priorAssigneesByIssue.get(issueNumber);
      target = prior?.find((login) => login.toLowerCase() !== viewerLower);
    }

    let ownership: GitHubIssueOwnership | undefined;
    if (target === undefined) {
      ownership = await this.viewIssueOwnership(issueNumber);
      if (ownership.author !== undefined && ownership.author.toLowerCase() !== viewerLower) {
        target = ownership.author;
      }
    }

    if (target !== undefined && target.toLowerCase() !== viewerLower) {
      const editArgs = [
        "issue",
        "edit",
        String(issueNumber),
        "--remove-assignee",
        viewer,
        "--add-assignee",
        target,
      ];
      if (this.opts.inProgressLabel !== undefined) {
        editArgs.push("--remove-label", this.opts.inProgressLabel);
      }
      await this.execRepo(editArgs);
      this.priorAssigneesByIssue.delete(issueNumber);
      return;
    }

    const isViewerAssignedQueue =
      this.opts.eligible.assignee === "me" ||
      (this.opts.eligible.assignee !== undefined &&
        this.opts.eligible.assignee.toLowerCase() === viewerLower);

    if (isViewerAssignedQueue) {
      const editArgs = ["issue", "edit", String(issueNumber), "--remove-assignee", viewer];
      if (this.opts.inProgressLabel !== undefined) {
        editArgs.push("--remove-label", this.opts.inProgressLabel);
      }
      await this.execRepo(editArgs);
      this.priorAssigneesByIssue.delete(issueNumber);
      return;
    }

    // Single-account or unowned handback: inspect the issue's current labels and
    // assignees so the item leaves the eligible queue instead of looping on the next tick.
    if (ownership === undefined) {
      ownership = await this.viewIssueOwnership(issueNumber);
    }

    const isSingleAccountHuman =
      (target !== undefined && target.toLowerCase() === viewerLower) ||
      (ownership.author !== undefined && ownership.author.toLowerCase() === viewerLower);
    const requireUnassigned =
      this.opts.eligible.assignee === "unassigned" || this.opts.eligible.assignee === "none";

    // When the queue requires unassigned issues and the authenticated viewer is
    // the human (single-account setup), keeping the viewer assigned removes both
    // top-level issues and epic sub-issues (labeled or not) from the queue while
    // preserving eligible labels so dependent `blocked_by` issues still treat
    // this issue as in scope.
    if (requireUnassigned && isSingleAccountHuman) {
      const editArgs = ["issue", "edit", String(issueNumber)];
      if (!ownership.assignees.some((login) => login.toLowerCase() === viewerLower)) {
        editArgs.push("--add-assignee", viewer);
      }
      if (this.opts.inProgressLabel !== undefined) {
        editArgs.push("--remove-label", this.opts.inProgressLabel);
      }
      if (editArgs.length > 3) {
        await this.execRepo(editArgs);
      }
      this.priorAssigneesByIssue.delete(issueNumber);
      return;
    }

    const queueLabelsLower = new Set(this.opts.eligible.labels.map((label) => label.toLowerCase()));
    const presentQueueLabels = ownership.labels.filter((label) =>
      queueLabelsLower.has(label.toLowerCase()),
    );

    const editArgs = ["issue", "edit", String(issueNumber)];
    if (presentQueueLabels.length > 0 || !requireUnassigned) {
      editArgs.push("--remove-assignee", viewer);
    } else if (!ownership.assignees.some((login) => login.toLowerCase() === viewerLower)) {
      // Unowned epic sub-issues (or unlabeled unassigned queues) do not carry eligible
      // queue labels directly; keeping the viewer assigned removes them from the unassigned
      // queue without modifying the parent epic's labels.
      editArgs.push("--add-assignee", viewer);
    }

    const removedLabelsLower = new Set<string>();
    const addRemoveLabel = (label: string): void => {
      const lower = label.toLowerCase();
      if (removedLabelsLower.has(lower)) return;
      removedLabelsLower.add(lower);
      editArgs.push("--remove-label", label);
    };
    if (this.opts.inProgressLabel !== undefined) {
      addRemoveLabel(this.opts.inProgressLabel);
    }
    for (const label of presentQueueLabels) {
      addRemoveLabel(label);
    }

    if (editArgs.length > 3) {
      await this.execRepo(editArgs);
    }
    if (presentQueueLabels.length > 0) {
      const removed = presentQueueLabels.map((label) => `\`${label}\``).join(", ");
      await this.comment(
        item,
        `Removed queue label(s) ${removed} on handback so the factory will not re-run this issue until re-labeled.\n\n${GHOSTRAIL_HANDBACK_MARKER}`,
      );
    }
    this.priorAssigneesByIssue.delete(issueNumber);
  }

  async reset(item: WorkItem): Promise<void> {
    const issueNumber = parseIssueNumber(item.id);
    const viewer = await this.ensureViewer();

    const editArgs = ["issue", "edit", String(issueNumber)];
    if (this.opts.eligible.assignee !== "me") {
      editArgs.push("--remove-assignee", viewer);
    }
    if (this.opts.inProgressLabel !== undefined) {
      editArgs.push("--remove-label", this.opts.inProgressLabel);
    }
    if (editArgs.length > 3) {
      await this.execRepo(editArgs);
    }
    this.priorAssigneesByIssue.delete(issueNumber);
  }

  async listSubIssues(parent: WorkItem): Promise<WorkItem[]> {
    const parentNumber = parseIssueNumber(parent.id);
    const parentRepoMatch =
      parent.url === undefined ? null : /\/([^/]+\/[^/]+)\/issues\/\d+(?:[/?#]|$)/.exec(parent.url);
    const targetRepoSlug = this.opts.repo ?? parentRepoMatch?.[1];
    const subNodes = await this.fetchSubIssues(parentNumber, targetRepoSlug);
    return subNodes.map((issue) => this.toWorkItem(issue));
  }

  async createSubIssue(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem> {
    const parentNumber = parseIssueNumber(parent.id);
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    const createArgs = [
      "api",
      "--method",
      "POST",
      `repos/${repoPath}/issues`,
      "-f",
      `title=${spec.title}`,
    ];
    if (spec.description !== undefined) {
      createArgs.push("-f", `body=${spec.description}`);
    }
    const createdResult = await this.execRaw(createArgs);
    const created = parseGitHubApiSingleIssue(createdResult.stdout);
    if (created === undefined || created.databaseId === undefined) {
      throw new Error("GitHub Issues: sub-issue create returned no issue number or database id");
    }

    try {
      await this.attachSubIssueWithCapRecovery(repoPath, parentNumber, created.databaseId, parent);
    } catch (attachError) {
      // Best-effort cleanup so retries never accumulate open orphan issues.
      try {
        await this.execRaw([
          "api",
          "--method",
          "PATCH",
          `repos/${repoPath}/issues/${created.number}`,
          "-f",
          "state=closed",
          "-f",
          "state_reason=not_planned",
        ]);
      } catch {
        // Preserve the original attach failure even if cleanup also fails.
      }
      throw attachError;
    }

    this.rememberDatabaseId(created);

    return {
      id: formatIssueId(created.number),
      title: created.title,
      ...(created.url === undefined ? {} : { url: created.url }),
    };
  }

  private async attachSubIssueWithCapRecovery(
    repoPath: string,
    parentNumber: number,
    subIssueDatabaseId: number,
    parent: WorkItem,
  ): Promise<void> {
    const attachArgs = [
      "api",
      "--method",
      "POST",
      `repos/${repoPath}/issues/${parentNumber}/sub_issues`,
      "-F",
      `sub_issue_id=${subIssueDatabaseId}`,
    ];
    try {
      await this.execRaw(attachArgs);
      return;
    } catch (attachError) {
      if (!isSubIssueLimitError(attachError)) throw attachError;
      // GitHub caps sub-issues per parent (including closed ones). Try
      // detaching the oldest closed factory cycle child to keep recurring
      // parents below the cap without losing closed issue/PR history.
      const detached = await this.detachOldestClosedCycleChild(repoPath, parentNumber, parent);
      if (!detached) {
        throw new SubIssueLimitError(extractGhErrorDetail(attachError), { cause: attachError });
      }
      try {
        await this.execRaw(attachArgs);
      } catch (retryError) {
        if (isSubIssueLimitError(retryError)) {
          throw new SubIssueLimitError(extractGhErrorDetail(retryError), { cause: retryError });
        }
        throw retryError;
      }
    }
  }

  private async detachOldestClosedCycleChild(
    repoPath: string,
    parentNumber: number,
    parent: WorkItem,
  ): Promise<boolean> {
    try {
      const parentRepoMatch =
        parent.url === undefined
          ? null
          : /\/([^/]+\/[^/]+)\/issues\/\d+(?:[/?#]|$)/.exec(parent.url);
      const subNodes = await this.fetchSubIssues(
        parentNumber,
        this.opts.repo ?? parentRepoMatch?.[1],
      );
      const closedCycle = subNodes
        .filter(
          (node) =>
            node.state === "closed" &&
            node.databaseId !== undefined &&
            isCycleChild({ title: node.title, description: node.body }),
        )
        .sort((a, b) => a.number - b.number)[0];
      if (closedCycle?.databaseId === undefined) return false;
      await this.execRaw([
        "api",
        "--method",
        "DELETE",
        `repos/${repoPath}/issues/${parentNumber}/sub_issue`,
        "-F",
        `sub_issue_id=${closedCycle.databaseId}`,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async linkBlockedBy(blocked: WorkItem, blocker: WorkItem): Promise<void> {
    const blockedNumber = parseIssueNumber(blocked.id);
    const blockerNumber = parseIssueNumber(blocker.id);
    const blockerDatabaseId = await this.databaseIdFor(blockerNumber);
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    try {
      await this.execRaw([
        "api",
        "--method",
        "POST",
        `repos/${repoPath}/issues/${blockedNumber}/dependencies/blocked_by`,
        "-F",
        `issue_id=${blockerDatabaseId}`,
      ]);
    } catch (error) {
      if (isDuplicateDependencyError(error)) return;
      throw error;
    }
  }

  async markDecomposed(parent: WorkItem): Promise<void> {
    const issueNumber = parseIssueNumber(parent.id);
    const viewer = await this.ensureViewer();
    const editArgs = ["issue", "edit", String(issueNumber), "--remove-assignee", viewer];
    const labelsToRemove = new Set<string>(this.opts.removeLabelsOnDecompose);
    if (this.opts.inProgressLabel !== undefined) {
      labelsToRemove.add(this.opts.inProgressLabel);
    }
    for (const label of labelsToRemove) {
      editArgs.push("--remove-label", label);
    }
    await this.execRepo(editArgs);
    this.priorAssigneesByIssue.delete(issueNumber);
  }

  async getTrustedAuthors(): Promise<readonly string[]> {
    try {
      return [await this.ensureViewer()];
    } catch {
      return [];
    }
  }

  private hasInProgressLabel(labels: readonly string[]): boolean {
    if (this.opts.inProgressLabel === undefined) return false;
    const target = this.opts.inProgressLabel.toLowerCase();
    return labels.some((label) => label.toLowerCase() === target);
  }

  private toWorkItem(issue: GitHubIssueNode): WorkItem {
    return {
      id: formatIssueId(issue.number),
      title: issue.title,
      ...(issue.url === undefined ? {} : { url: issue.url }),
      ...(issue.body === undefined ? {} : { description: issue.body }),
    };
  }

  private rememberDatabaseId(issue: GitHubIssueNode): void {
    if (issue.databaseId !== undefined) {
      this.databaseIdByNumber.set(issue.number, issue.databaseId);
    }
  }

  private async databaseIdFor(issueNumber: number): Promise<number> {
    const cached = this.databaseIdByNumber.get(issueNumber);
    if (cached !== undefined) return cached;
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    const result = await this.execRaw(["api", `repos/${repoPath}/issues/${issueNumber}`]);
    const issue = parseGitHubApiSingleIssue(result.stdout);
    if (issue?.databaseId === undefined) {
      throw new Error(`GitHub Issues: could not resolve database id for GH-${issueNumber}`);
    }
    this.databaseIdByNumber.set(issueNumber, issue.databaseId);
    return issue.databaseId;
  }

  private async fetchSubIssues(
    parentNumber: number,
    targetRepoSlug?: string,
  ): Promise<GitHubIssueNode[]> {
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    const expectedRepo = targetRepoSlug ?? this.opts.repo;
    const trusted: GitHubIssueNode[] = [];
    let skippedUntrusted = 0;
    let skippedCrossRepo = 0;

    for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
      const endpoint = `repos/${repoPath}/issues/${parentNumber}/sub_issues?per_page=${ISSUES_PER_PAGE}&page=${page}`;
      const result = await this.execRaw(["api", endpoint]);
      const { rawCount, issues } = parseGitHubApiIssuesPage(result.stdout);

      for (const issue of issues) {
        if (
          issue.repoSlug !== undefined &&
          expectedRepo !== undefined &&
          issue.repoSlug.toLowerCase() !== expectedRepo.toLowerCase()
        ) {
          skippedCrossRepo += 1;
          continue;
        }
        if (
          issue.authorAssociation === undefined ||
          !TRUSTED_GITHUB_ASSOCIATIONS.has(issue.authorAssociation.toUpperCase())
        ) {
          skippedUntrusted += 1;
          continue;
        }
        this.rememberDatabaseId(issue);
        trusted.push(issue);
      }

      if (rawCount < ISSUES_PER_PAGE) break;
    }

    if (skippedUntrusted > 0) {
      const noun = skippedUntrusted === 1 ? "sub-issue" : "sub-issues";
      this.onWarn(
        `GitHub Issues: skipped ${skippedUntrusted} ${noun} on GH-${parentNumber} with untrusted author_association`,
      );
    }

    if (skippedCrossRepo > 0) {
      const noun = skippedCrossRepo === 1 ? "sub-issue" : "sub-issues";
      this.onWarn(
        `GitHub Issues: skipped ${skippedCrossRepo} cross-repository ${noun} on GH-${parentNumber}`,
      );
    }

    return trusted;
  }

  private async fetchBlockers(
    issueNumber: number,
    parentLabelsCache: Map<string, string[]>,
    blockerCommentCache: Map<number, boolean>,
    targetRepoSlug?: string,
  ): Promise<BlockerRef[]> {
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    const required = this.opts.eligible.labels;
    const blockers: BlockerRef[] = [];

    for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
      const endpoint = `repos/${repoPath}/issues/${issueNumber}/dependencies/blocked_by?per_page=${ISSUES_PER_PAGE}&page=${page}`;
      let stdout: string;
      try {
        const result = await this.execRaw(["api", endpoint]);
        stdout = result.stdout;
      } catch (error) {
        if (isNotFoundOrGoneError(error)) {
          if (!this.warnedUnsupportedDependencies) {
            this.warnedUnsupportedDependencies = true;
            this.onWarn(
              "GitHub Issues: issue dependencies endpoint returned 404/410; treating issues as unblocked",
            );
          }
          return [];
        }
        throw error;
      }

      const { rawCount, issues } = parseGitHubApiIssuesPage(stdout);
      for (const blocker of issues) {
        const done = blocker.state === "closed";
        const isCrossRepo =
          blocker.repoSlug !== undefined &&
          targetRepoSlug !== undefined &&
          blocker.repoSlug.toLowerCase() !== targetRepoSlug.toLowerCase();

        if (isCrossRepo) {
          // Cross-repository blockers live outside this factory's repo; never
          // cache their database id under a local issue number or query the
          // local repo's /parent endpoint for them.
          blockers.push({
            identifier: `${blocker.repoSlug}#${blocker.number}`,
            done,
            inScope: done,
          });
          continue;
        }

        this.rememberDatabaseId(blocker);
        let inScope = done || hasAllLabels(blocker.labels, required);
        if (!inScope && blocker.parentIssueUrl !== undefined) {
          const parentLabels = await this.fetchParentLabels(
            blocker.number,
            blocker.parentIssueUrl,
            parentLabelsCache,
          );
          inScope = hasAllLabels(parentLabels, required);
        }
        if (!inScope) {
          // A blocker previously handed back on a label-only or unowned queue
          // had its eligible labels stripped with a dedicated handback marker;
          // keep treating it as in scope so dependent issues wait quietly while
          // generic failed-run comments still escalate if a human removes labels.
          inScope = await this.hasGhostrailHandbackComment(blocker.number, blockerCommentCache);
        }
        blockers.push({
          identifier: formatIssueId(blocker.number),
          done,
          inScope,
        });
      }

      if (rawCount < ISSUES_PER_PAGE) break;
    }

    return blockers;
  }

  private async hasGhostrailHandbackComment(
    issueNumber: number,
    cache: Map<number, boolean>,
  ): Promise<boolean> {
    const cached = cache.get(issueNumber);
    if (cached !== undefined) return cached;
    try {
      const comments = await this.listComments({ id: formatIssueId(issueNumber), title: "" });
      const marked = comments.some((comment) => comment.body.includes(GHOSTRAIL_HANDBACK_MARKER));
      cache.set(issueNumber, marked);
      return marked;
    } catch (error) {
      if (isNotFoundOrGoneError(error)) {
        cache.set(issueNumber, false);
        return false;
      }
      throw error;
    }
  }

  private async fetchParentLabels(
    issueNumber: number,
    parentIssueUrl: string,
    cache: Map<string, string[]>,
  ): Promise<string[]> {
    const cached = cache.get(parentIssueUrl);
    if (cached !== undefined) return cached;
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    try {
      const result = await this.execRaw(["api", `repos/${repoPath}/issues/${issueNumber}/parent`]);
      const parent = parseGitHubApiSingleIssue(result.stdout);
      const labels = parent?.labels ?? [];
      cache.set(parentIssueUrl, labels);
      return labels;
    } catch (error) {
      if (isNotFoundOrGoneError(error)) {
        cache.set(parentIssueUrl, []);
        return [];
      }
      throw error;
    }
  }

  private async ensureViewer(): Promise<string> {
    if (this.viewerLogin !== undefined) return this.viewerLogin;
    const result = await this.execRaw(["api", "user", "--jq", ".login"]);
    const login = parseViewerLogin(result.stdout);
    if (login === undefined) {
      throw new Error("GitHub Issues: could not resolve authenticated viewer login");
    }
    this.viewerLogin = login;
    return login;
  }

  private async viewIssueOwnership(issueNumber: number): Promise<GitHubIssueOwnership> {
    const result = await this.execRepo([
      "issue",
      "view",
      String(issueNumber),
      "--json",
      "author,assignees,labels",
    ]);
    return parseIssueOwnership(result.stdout);
  }

  private async execRepo(args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    const scoped = this.opts.repo === undefined ? args : [...args, "--repo", this.opts.repo];
    return this.execRaw(scoped);
  }

  private async execRaw(args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    const result = await this.run(args);
    if (result.exitCode !== 0) {
      throw new Error(
        `gh ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
    return result;
  }
}

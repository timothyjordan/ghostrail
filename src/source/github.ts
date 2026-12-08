import type { EligibleFilter } from "../config/schema.js";
import type { Comment, Source, WorkItem } from "../loop/ports.js";
import type { GhRunner } from "../publish/gh.js";
import { GHOSTRAIL_MARKER } from "../publish/githost.js";

/** A GitHub issue as parsed from `gh issue list --json ...`. */
export interface GitHubIssueNode {
  number: number;
  title: string;
  url?: string;
  body?: string;
  assignees: string[];
  labels: string[];
  authorAssociation?: string;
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
  /** Optional label added on claim and removed on reset or reassign. */
  inProgressLabel?: string;
  /** Optional GitHub login to assign when handing a blocked item back to a human. */
  humanAssignee?: string;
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
  maxItems: number;
}

const ISSUES_PER_PAGE = 100;
const MAX_ISSUE_PAGES = 10;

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
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    // GitHub's REST /issues endpoint includes pull requests; skip them.
    if (record.pull_request !== undefined && record.pull_request !== null) continue;
    const { number, title, body } = record;
    if (
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      number <= 0 ||
      typeof title !== "string"
    ) {
      continue;
    }
    const url =
      typeof record.html_url === "string" && record.html_url.length > 0
        ? record.html_url
        : typeof record.url === "string" && record.url.length > 0
          ? record.url
          : undefined;
    const trimmedBody = typeof body === "string" ? body.trim() : "";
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
    issues.push({
      number,
      title,
      ...(url === undefined ? {} : { url }),
      ...(trimmedBody.length > 0 ? { body: trimmedBody } : {}),
      assignees,
      labels: extractLabelNames(record.labels),
      ...(authorAssociation === undefined ? {} : { authorAssociation }),
    });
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

/**
 * GitHub Issues implementation of the {@link Source} port over the `gh` CLI.
 *
 * Eligible issues are discovered via label, state, and assignee filters.
 * Claiming assigns the authenticated GitHub user (and optionally adds an
 * in-progress label); reset unassigns the bot to return the issue to the
 * eligible pool; reassignToHuman hands blocked issues back to a prior assignee,
 * a configured human login, or the issue author.
 */
export class GitHubIssuesSource implements Source {
  private readonly run: GhRunner;
  private readonly opts: ResolvedOptions;
  private readonly onWarn: (message: string) => void;
  private viewerLogin?: string;
  private readonly priorAssigneesByIssue = new Map<number, string[]>();

  constructor(run: GhRunner, opts: GitHubIssuesSourceOptions) {
    this.run = run;
    this.opts = {
      ...(opts.repo === undefined ? {} : { repo: opts.repo }),
      eligible: opts.eligible,
      ...(opts.inProgressLabel === undefined ? {} : { inProgressLabel: opts.inProgressLabel }),
      ...(opts.humanAssignee === undefined ? {} : { humanAssignee: opts.humanAssignee }),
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

    const trusted: GitHubIssueNode[] = [];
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
        if (
          issue.authorAssociation === undefined ||
          !TRUSTED_GITHUB_ASSOCIATIONS.has(issue.authorAssociation.toUpperCase())
        ) {
          skippedUntrusted += 1;
          continue;
        }
        trusted.push(issue);
        if (trusted.length >= this.opts.maxItems) {
          break;
        }
      }

      if (trusted.length >= this.opts.maxItems || rawCount < ISSUES_PER_PAGE) {
        break;
      }
    }

    if (skippedUntrusted > 0) {
      const noun = skippedUntrusted === 1 ? "issue" : "issues";
      this.onWarn(
        `GitHub Issues: skipped ${skippedUntrusted} eligible ${noun} with untrusted author_association`,
      );
    }

    return trusted.map((issue) => ({
      id: formatIssueId(issue.number),
      title: issue.title,
      ...(issue.url === undefined ? {} : { url: issue.url }),
      ...(issue.body === undefined ? {} : { description: issue.body }),
    }));
  }

  async claim(item: WorkItem): Promise<boolean> {
    const issueNumber = parseIssueNumber(item.id);
    const viewer = await this.ensureViewer();
    const ownership = await this.viewIssueOwnership(issueNumber);

    if (this.opts.eligible.assignee === "unassigned" && ownership.assignees.length > 0) {
      return false;
    }
    if (this.opts.eligible.assignee !== "me" && ownership.assignees.includes(viewer)) {
      return false;
    }
    if (
      this.opts.inProgressLabel !== undefined &&
      ownership.labels.includes(this.opts.inProgressLabel)
    ) {
      return false;
    }

    const priorHumans = ownership.assignees.filter((login) => login !== viewer);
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

    let target = this.opts.humanAssignee;
    if (target === undefined) {
      const prior = this.priorAssigneesByIssue.get(issueNumber);
      target = prior?.find((login) => login !== viewer);
    }
    if (target === undefined) {
      const ownership = await this.viewIssueOwnership(issueNumber);
      if (ownership.author !== undefined && ownership.author !== viewer) {
        target = ownership.author;
      }
    }

    const editArgs = ["issue", "edit", String(issueNumber), "--remove-assignee", viewer];
    if (target !== undefined && target !== viewer) {
      editArgs.push("--add-assignee", target);
    }
    if (this.opts.inProgressLabel !== undefined) {
      editArgs.push("--remove-label", this.opts.inProgressLabel);
    }
    await this.execRepo(editArgs);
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

  async getTrustedAuthors(): Promise<readonly string[]> {
    try {
      return [await this.ensureViewer()];
    } catch {
      return [];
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

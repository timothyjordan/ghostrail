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
}

interface ResolvedOptions {
  repo?: string;
  eligible: EligibleFilter;
  inProgressLabel?: string;
  humanAssignee?: string;
  maxItems: number;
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
    if (entry === null || typeof entry !== "object") continue;
    const name = (entry as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) names.push(name);
  }
  return names;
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
    if (opts.viewerLogin !== undefined && opts.viewerLogin.length > 0) {
      this.viewerLogin = opts.viewerLogin;
    }
  }

  async listEligible(): Promise<WorkItem[]> {
    const result = await this.execRepo(ghIssueListArgs(this.opts.eligible, this.opts.maxItems));
    const issues = parseGitHubIssues(result.stdout);
    const filtered =
      this.opts.eligible.assignee === "unassigned"
        ? issues.filter((issue) => issue.assignees.length === 0)
        : issues;
    const trusted: GitHubIssueNode[] = [];
    for (const issue of filtered) {
      const association =
        issue.authorAssociation ?? (await this.fetchIssueAuthorAssociation(issue.number));
      if (
        association === undefined ||
        !TRUSTED_GITHUB_ASSOCIATIONS.has(association.toUpperCase())
      ) {
        continue;
      }
      trusted.push(issue);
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

  private async fetchIssueAuthorAssociation(issueNumber: number): Promise<string | undefined> {
    const repoPath = this.opts.repo ?? "{owner}/{repo}";
    try {
      const result = await this.execRaw([
        "api",
        `repos/${repoPath}/issues/${issueNumber}`,
        "--jq",
        ".author_association",
      ]);
      const association = result.stdout.trim();
      return association.length > 0 ? association : undefined;
    } catch {
      return undefined;
    }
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

import type { GitHost, OpenPr, PrComment, PrRef, PrSpec } from "./githost.js";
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

/** Parse `gh pr list --json number,url,headRefName` output into open PRs. */
export function parseOpenPrList(stdout: string): OpenPr[] {
  const rows = safeJsonArray(stdout);
  const prs: OpenPr[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const { number, url, headRefName } = record;
    if (typeof number === "number" && typeof url === "string" && typeof headRefName === "string") {
      prs.push({ number, url, headBranch: headRefName });
    }
  }
  return prs;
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
    const { body, createdAt } = record;
    if (typeof author === "string" && typeof body === "string" && typeof createdAt === "string") {
      result.push({ author, body, createdAt });
    }
  }
  return result;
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

  /**
   * @param run The `gh` runner.
   * @param repoSlug Optional `owner/repo`. When set, every `gh` invocation is
   * scoped to it with `--repo`, so commands resolve the target repo from the
   * GitHub API rather than a local checkout. Required for the fully-ephemeral
   * flow, where the host has no clone.
   */
  constructor(run: GhRunner, repoSlug?: string) {
    this.run = run;
    this.repoSlug = repoSlug;
  }

  async openPr(spec: PrSpec): Promise<PrRef> {
    const result = await this.exec(ghOpenPrArgs(spec));
    return parsePrUrl(result.stdout);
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
      "number,url,headRefName",
    ]);
    return parseOpenPrList(result.stdout);
  }

  async listComments(prNumber: number): Promise<PrComment[]> {
    const result = await this.exec(["pr", "view", String(prNumber), "--json", "comments"]);
    return parseCommentList(result.stdout);
  }

  async postComment(prNumber: number, body: string): Promise<void> {
    await this.exec(["pr", "comment", String(prNumber), "--body", body]);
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

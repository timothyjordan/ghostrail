import type { GitHost, OpenPr, PrComment, PrRef, PrSpec } from "./githost.js";
import { parsePrUrl } from "./githost.js";

/** Runs `gh` with the given args (in the repo) and resolves its result. */
export type GhRunner = (
  args: readonly string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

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

  constructor(run: GhRunner) {
    this.run = run;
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
    const result = await this.run(args);
    if (result.exitCode !== 0) {
      throw new Error(
        `gh ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
    return result;
  }
}

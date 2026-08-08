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
 * `git add` arguments that stage everything except the factory's scratch dir.
 * Without the exclusion a bare `git add -A` sweeps `.ghostrail/result.json` (and
 * any staged artifacts) into every factory PR.
 */
export function gitAddAllArgs(): string[] {
  return ["add", "-A", "--", ".", `:(exclude)${SCRATCH_DIR}`];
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
}

/** A comment on a PR. */
export interface PrComment {
  /** Login/handle of the comment's author. */
  author: string;
  body: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

/** A code-hosting provider (GitHub today), abstracted so the flows are testable. */
export interface GitHost {
  openPr(spec: PrSpec): Promise<PrRef>;
  listOpenPrs(label: string): Promise<OpenPr[]>;
  listComments(prNumber: number): Promise<PrComment[]>;
  postComment(prNumber: number, body: string): Promise<void>;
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

/**
 * Build the PR body: the agent's summary, a footer linking the tracker item, and
 * the hidden ghostrail marker so the respond pass can recognize its own PRs.
 */
export function prBody(item: WorkItem, summary: string): string {
  const lines = [summary.trim(), "", `Factory run for ${item.id}.`];
  if (item.url !== undefined && item.url.length > 0) lines.push(item.url);
  lines.push("", GHOSTRAIL_MARKER);
  return lines.join("\n");
}

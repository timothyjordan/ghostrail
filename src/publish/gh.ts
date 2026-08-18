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
      "number,url,headRefName",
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
      "number,url,headRefName",
    ]);
    return parseOpenPrList(result.stdout)[0];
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

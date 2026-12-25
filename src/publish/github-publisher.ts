import type { Backend, ExecResult, Workspace } from "../backend/types.js";
import type { Publisher, PullRequest, PullRequestContent, WorkItem } from "../loop/ports.js";
import type { GitHost } from "./githost.js";
import { commitMessage, gitStageAllArgs, isNonFastForward, prBody } from "./githost.js";
import { type PathGuardRules, assertStagedPathsAllowed } from "./path-guard.js";

export interface PublisherOptions {
  baseBranch: string;
  /** Labels to apply to opened PRs. Defaults to `["ghostrail"]`. */
  labels?: readonly string[];
  /** Conventional-commit type for the commit + PR title. Defaults to `fix`. */
  commitType?: string;
  /** Open PRs as drafts (the content-factory default). */
  draft?: boolean;
  /** Open PR as draft then immediately mark ready for review (`gh pr ready`). */
  openAsDraftThenReady?: boolean;
  /** Optional glob allowlist enforced against staged files before committing. */
  allowedPaths?: readonly string[];
  /** Optional glob denylist enforced against staged files before committing. */
  forbiddenPaths?: readonly string[];
  /** Optional warning sink for non-fatal post-creation notices (e.g. failed draft-to-ready transition). */
  onWarn?: (message: string) => void;
  /** `owner/repo` slug of the target repository, used for same-repo vs cross-repo closing keywords. */
  repoSlug?: string;
  /** When true, pass `-s` to `git commit` so git appends a `Signed-off-by` trailer (for DCO repos). */
  signoff?: boolean;
}

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

function defaultWarn(message: string): void {
  process.stderr.write(`[warn] ${message}\n`);
}

/**
 * Opens the pull request for a green run and never merges. It commits the
 * agent's file changes and pushes the branch through the backend (so it works
 * wherever the workspace lives), then opens the PR through the {@link GitHost}.
 * The commit fails loudly if the agent produced no changes.
 */
export class GitHubPublisher implements Publisher {
  private readonly backend: Backend;
  private readonly host: GitHost;
  private readonly baseBranch: string;
  private readonly labels: readonly string[];
  private readonly commitType: string;
  private readonly draft: boolean;
  private readonly openAsDraftThenReady: boolean;
  private readonly signoff: boolean;
  private readonly pathGuard?: PathGuardRules;
  private readonly onWarn: (message: string) => void;
  private readonly repoSlug?: string;

  constructor(backend: Backend, host: GitHost, options: PublisherOptions) {
    this.backend = backend;
    this.host = host;
    this.baseBranch = options.baseBranch;
    this.labels = options.labels ?? ["ghostrail"];
    this.commitType = options.commitType ?? "fix";
    this.draft = options.draft ?? false;
    this.openAsDraftThenReady = options.openAsDraftThenReady ?? false;
    this.signoff = options.signoff ?? false;
    this.onWarn = options.onWarn ?? defaultWarn;
    if (options.allowedPaths !== undefined || options.forbiddenPaths !== undefined) {
      this.pathGuard = {
        baseBranch: options.baseBranch,
        ...(options.allowedPaths === undefined ? {} : { allowedPaths: options.allowedPaths }),
        ...(options.forbiddenPaths === undefined ? {} : { forbiddenPaths: options.forbiddenPaths }),
      };
    }
    if (options.repoSlug !== undefined) {
      this.repoSlug = options.repoSlug;
    }
  }

  async openPullRequest(
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    content: PullRequestContent = {},
  ): Promise<PullRequest> {
    const type = content.commitType ?? this.commitType;
    for (const args of gitStageAllArgs()) await this.git(workspace, args);
    const guardRules =
      this.pathGuard === undefined
        ? undefined
        : {
            ...this.pathGuard,
            ...(content.baseRef === undefined ? {} : { baseRef: content.baseRef }),
          };
    await assertStagedPathsAllowed(this.backend, workspace, guardRules);
    const commit = await this.backend.exec(
      workspace,
      [
        "git",
        ...GIT_NO_HOOKS,
        "commit",
        ...(this.signoff ? ["-s"] : []),
        "-m",
        commitMessage(item.id, item.title, type),
        "-m",
        `Ghostrail-Pass: run\nGhostrail-Item: ${item.id}`,
      ],
      { forwardEnv: false },
    );
    if (commit.exitCode !== 0) {
      throw new Error(
        `commit failed (no changes to commit?): ${commit.stderr.trim() || commit.stdout.trim()}`,
      );
    }

    await this.push(workspace);

    const pr = await this.host.openPr({
      baseBranch: this.baseBranch,
      headBranch: workspace.branch,
      title: commitMessage(item.id, item.title, type),
      body: prBody(
        item,
        summary,
        content.testPlan,
        this.repoSlug === undefined ? undefined : { repoSlug: this.repoSlug },
      ),
      labels: this.labels,
      draft: this.draft || this.openAsDraftThenReady,
    });
    if (this.openAsDraftThenReady && !this.draft && this.host.markPrReady !== undefined) {
      await this.markReadyBestEffort(pr);
    }
    return pr;
  }

  private async markReadyBestEffort(pr: PullRequest): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.host.markPrReady?.(pr.number);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    this.onWarn(
      `PR #${pr.number} (${pr.url}) was opened as a draft, but marking it ready for review failed: ${detail}`,
    );
  }

  /**
   * Push the branch, recovering from the one rejection a factory retry causes
   * on its own.
   *
   * A branch name is derived from the item id, so every attempt at an item uses
   * the same name. A run that failed *after* pushing leaves that branch on the
   * remote, and the next attempt branches from the base and pushes a divergent
   * commit, which git rejects as non-fast-forward. Left alone, one post-push
   * failure wedges the item forever: every later run redoes the agent and the
   * gate, then dies here.
   *
   * So on a rejection, ask whether anyone is actually looking at that branch.
   * With no open PR it is an unreviewed factory branch holding a commit nobody
   * has been shown, and the new commit is the one that matters, so force-push
   * over it. With an open PR a human is involved: fail, name the PR, and point
   * at the respond pass, which is what carries work forward on a PR that exists.
   *
   * Plain `--force`, not `--force-with-lease`: the workspace is a fresh clone
   * that never fetched the diverged branch, so there is no remote-tracking ref
   * for a lease to check and it would refuse. The open-PR check is the safety
   * gate, and it runs before anything is overwritten.
   */
  private async execPush(workspace: Workspace, force: boolean): Promise<ExecResult> {
    if (this.backend.pushBranch !== undefined) {
      return this.backend.pushBranch(workspace, { branch: workspace.branch, force });
    }
    const args = force
      ? ["push", "--force", "-u", "origin", workspace.branch]
      : ["push", "-u", "origin", workspace.branch];
    return this.backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "-c", "credential.helper=", ...args],
      { forwardEnv: GIT_NETWORK_ENV },
    );
  }

  private async push(workspace: Workspace): Promise<void> {
    const args = ["push", "-u", "origin", workspace.branch];
    const result = await this.execPush(workspace, false);
    if (result.exitCode === 0) return;

    const output = `${result.stderr}\n${result.stdout}`;
    if (!isNonFastForward(output)) {
      throw new Error(`git ${args.join(" ")} failed: ${output.trim()}`);
    }

    const open = await this.host.findOpenPrByBranch(workspace.branch);
    if (open !== undefined) {
      const openPr = `#${open.number}, ${open.url}`;
      const rejected = `git ${args.join(" ")} was rejected`;
      throw new Error(
        `${rejected} and ${workspace.branch} already has an open PR (${openPr}); leaving it alone. Let the respond pass carry that PR forward, or close it and delete the branch to start over.`,
      );
    }

    const forceResult = await this.execPush(workspace, true);
    if (forceResult.exitCode !== 0) {
      throw new Error(
        `git push --force -u origin ${workspace.branch} failed: ${forceResult.stderr.trim() || forceResult.stdout.trim()}`,
      );
    }
  }

  private async git(
    workspace: Workspace,
    args: readonly string[],
    forwardEnv: readonly string[] | false = false,
  ): Promise<void> {
    const result = await this.backend.exec(workspace, ["git", ...GIT_NO_HOOKS, ...args], {
      forwardEnv,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
  }
}

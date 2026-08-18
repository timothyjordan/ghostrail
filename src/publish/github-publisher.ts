import type { Backend, Workspace } from "../backend/types.js";
import type { Publisher, PullRequest, WorkItem } from "../loop/ports.js";
import type { GitHost } from "./githost.js";
import { commitMessage, gitStageAllArgs, prBody } from "./githost.js";

export interface PublisherOptions {
  baseBranch: string;
  /** Labels to apply to opened PRs. Defaults to `["ghostrail"]`. */
  labels?: readonly string[];
  /** Conventional-commit type for the commit + PR title. Defaults to `fix`. */
  commitType?: string;
  /** Open PRs as drafts (the content-factory default). */
  draft?: boolean;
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

  constructor(backend: Backend, host: GitHost, options: PublisherOptions) {
    this.backend = backend;
    this.host = host;
    this.baseBranch = options.baseBranch;
    this.labels = options.labels ?? ["ghostrail"];
    this.commitType = options.commitType ?? "fix";
    this.draft = options.draft ?? false;
  }

  async openPullRequest(
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    commitType?: string,
  ): Promise<PullRequest> {
    const type = commitType ?? this.commitType;
    for (const args of gitStageAllArgs()) await this.git(workspace, args);
    const commit = await this.backend.exec(workspace, [
      "git",
      "commit",
      "-m",
      commitMessage(item.id, item.title, type),
    ]);
    if (commit.exitCode !== 0) {
      throw new Error(
        `commit failed (no changes to commit?): ${commit.stderr.trim() || commit.stdout.trim()}`,
      );
    }

    await this.git(workspace, ["push", "-u", "origin", workspace.branch]);

    return this.host.openPr({
      baseBranch: this.baseBranch,
      headBranch: workspace.branch,
      title: commitMessage(item.id, item.title, type),
      body: prBody(item, summary),
      labels: this.labels,
      draft: this.draft,
    });
  }

  private async git(workspace: Workspace, args: readonly string[]): Promise<void> {
    const result = await this.backend.exec(workspace, ["git", ...args]);
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
  }
}

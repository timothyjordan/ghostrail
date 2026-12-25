import { randomUUID } from "node:crypto";
import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import { stageArtifacts } from "../global/stage.js";
import type { AgentOutcome, Logger, WorkItem } from "../loop/ports.js";
import type { OpenPr, PrComment } from "../publish/githost.js";
import {
  type PathGuardRules,
  PathGuardrailError,
  capturePreAgentHead,
  hasPathGuardRules,
} from "../publish/path-guard.js";
import { redactSecrets } from "../secrets/redact.js";
import { emitEvent } from "../store/events.js";
import { findExistingRunId } from "./run-id.js";
import { latestTimestamp } from "./select.js";
import {
  FEEDBACK_PATH,
  GitCommitError,
  type RespondConfig,
  type RespondDeps,
  type RespondResult,
  UnresolvedConflictError,
  commitAndPush,
  markedComment,
} from "./shared.js";

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

/**
 * Parse `git diff --name-only --diff-filter=U` output into the paths still
 * carrying unresolved conflict markers, one per line, blank lines dropped.
 */
export function parseUnmergedPaths(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The instruction the agent gets in place of human feedback: resolve the merge, nothing else. */
export function renderConflictInstruction(baseBranch: string, files: readonly string[]): string {
  const list = files.map((file) => `- ${file}`).join("\n");
  return [
    "# Resolve merge conflicts",
    "",
    `Merging \`${baseBranch}\` into this branch left conflict markers in:`,
    "",
    list,
    "",
    "Resolve every conflict so the result is correct and consistent with both",
    "sides' intent. Do not address anything else: no other feedback, no",
    "unrelated cleanup.",
  ].join("\n");
}

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

/** The workspace's current commit, or undefined when git cannot report one. */
async function headSha(backend: Backend, workspace: Workspace): Promise<string | undefined> {
  const result = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, "rev-parse", "HEAD"], {
    forwardEnv: false,
  });
  if (result.exitCode !== 0) return undefined;
  const sha = result.stdout.trim();
  return sha.length > 0 ? sha : undefined;
}

type MergeOutcome =
  | { status: "up-to-date" }
  | { status: "merged" }
  | { status: "conflict"; files: readonly string[] };

/**
 * Fetch `baseBranch` and merge it into the workspace's current branch.
 * Distinguishes a real conflict (unresolved paths after a failed merge) from
 * any other merge failure, which is thrown rather than silently treated as a
 * conflict with nothing to resolve.
 */
async function mergeBaseIntoBranch(
  backend: Backend,
  workspace: Workspace,
  baseBranch: string,
  signoff = false,
): Promise<MergeOutcome> {
  const fetch = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "fetch", "origin", baseBranch],
    { forwardEnv: GIT_NETWORK_ENV },
  );
  if (fetch.exitCode !== 0) {
    throw new Error(
      `git fetch origin ${baseBranch} failed: ${fetch.stderr.trim() || fetch.stdout.trim()}`,
    );
  }

  const before = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, "rev-parse", "HEAD"], {
    forwardEnv: false,
  });
  const merge = await backend.exec(
    workspace,
    [
      "git",
      ...GIT_NO_HOOKS,
      "merge",
      `origin/${baseBranch}`,
      "--no-edit",
      ...(signoff ? ["--signoff"] : []),
    ],
    { forwardEnv: false },
  );
  if (merge.exitCode === 0) {
    const after = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, "rev-parse", "HEAD"], {
      forwardEnv: false,
    });
    return { status: before.stdout.trim() === after.stdout.trim() ? "up-to-date" : "merged" };
  }

  const unmerged = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "diff", "-z", "--name-only", "--diff-filter=U"],
    { forwardEnv: false },
  );
  const files = unmerged.stdout.split("\0").filter((path) => path.length > 0);
  if (files.length === 0) {
    throw new Error(
      `git merge origin/${baseBranch} failed: ${merge.stderr.trim() || merge.stdout.trim()}`,
    );
  }
  return { status: "conflict", files };
}

/**
 * Ask the configured agent to resolve the conflicted files left by
 * {@link mergeBaseIntoBranch}, using the same agent/guardrails the ordinary
 * respond flow uses for feedback, but with a dedicated instruction in place
 * of the human's comment.
 */
async function resolveWithAgent(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  workspace: Workspace,
  baseBranch: string,
  files: readonly string[],
): Promise<AgentOutcome> {
  await writeWorkspaceFile(
    deps.backend,
    workspace,
    FEEDBACK_PATH,
    renderConflictInstruction(baseBranch, files),
  );
  const item: WorkItem = {
    id: `PR-${pr.number}-merge`,
    title: `resolve conflicts with ${baseBranch} for PR #${pr.number}`,
    url: pr.url,
  };
  return deps.agent.run({
    backend: deps.backend,
    workspace,
    item,
    agent: config.agent,
    guardrails: config.guardrails,
    passKind: "respond",
  });
}

/** `resolveConflictsAndMerge`, guaranteed not to throw (see `respondToPrSafely`'s reasoning). */
export async function resolveConflictsAndMergeSafely(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  fresh: readonly PrComment[],
  logger: Logger,
): Promise<RespondResult> {
  try {
    return await resolveConflictsAndMerge(deps, config, pr, fresh, logger);
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`merge #${pr.number}: ${message}`);
    return { prNumber: pr.number, state: "failed", summary: message };
  }
}

async function resolveConflictsAndMerge(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  fresh: readonly PrComment[],
  logger: Logger,
): Promise<RespondResult> {
  // This is a respond pass like any other: it provisions a workspace and runs
  // an agent, so it belongs on the board and the dashboard while it runs and
  // once it lands (TJ-1653). Like the comment-answering pass it continues the
  // row the item already has rather than opening one beside it (TJ-1665):
  // resolving conflicts and merging is the last thing that happens to that
  // item, not a separate item.
  const existingRunId = await findExistingRunId(deps, pr, logger);
  const runId = existingRunId ?? randomUUID();
  let workspace: Workspace | undefined;
  try {
    if (existingRunId === undefined) {
      await emitEvent(deps.events, {
        type: "claimed",
        runId,
        ts: Date.now(),
        itemId: `PR-${pr.number}-merge`,
        title: `resolve conflicts with ${deps.baseBranch} for PR #${pr.number}`,
        url: pr.url,
      });
      await emitEvent(deps.events, {
        type: "pr_opened",
        runId,
        ts: Date.now(),
        prNumber: pr.number,
        prUrl: pr.url,
      });
    }

    workspace = await deps.backend.provision({
      repoPath: deps.repoSource ?? deps.repoPath,
      baseBranch: pr.headBranch,
      branch: pr.headBranch,
      mode: "attach",
      ...(deps.repoSource === undefined ? {} : { clone: true }),
      // The configured image, not the backend's default: this pass runs git
      // inside the workspace and the default has none (TJ-1680).
      ...(deps.image === undefined ? {} : { image: deps.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });
    if (
      deps.globalStore !== undefined &&
      deps.artifacts !== undefined &&
      deps.artifacts.length > 0
    ) {
      await stageArtifacts(deps.backend, workspace, deps.globalStore, deps.artifacts, logger);
    }

    const result = await runMerge(deps, config, pr, workspace, runId, logger);
    const summary = result.summary === undefined ? undefined : redact(result.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && summary !== undefined ? { error: summary } : {}),
      ...(result.state !== "failed" && summary !== undefined ? { summary } : {}),
    });

    const mark = latestTimestamp(fresh);
    if (mark !== undefined) await deps.watermarks.set(pr.number, mark);
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`merge #${pr.number}: errored: ${message}`);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "failed",
      error: message,
    });
    return { prNumber: pr.number, state: "failed", summary: message };
  } finally {
    if (workspace !== undefined) {
      try {
        await deps.backend.teardown(workspace);
      } catch {
        // best-effort
      }
    }
  }
}

async function runMerge(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  workspace: Workspace,
  runId: string,
  logger: Logger,
): Promise<RespondResult> {
  const merge = await mergeBaseIntoBranch(
    deps.backend,
    workspace,
    deps.baseBranch,
    config.signoff === true,
  );

  if (merge.status === "conflict") {
    const baseGuardRules: PathGuardRules = {
      ...(config.allowedPaths === undefined ? {} : { allowedPaths: config.allowedPaths }),
      ...(config.forbiddenPaths === undefined ? {} : { forbiddenPaths: config.forbiddenPaths }),
    };
    const hasPathGuard = hasPathGuardRules(baseGuardRules);
    let mergeTargetRef: string | undefined;
    let preAgentHead: string | undefined;
    if (hasPathGuard) {
      const mergeHead = await deps.backend.exec(
        workspace,
        ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", "MERGE_HEAD"],
        { forwardEnv: false },
      );
      const mergeHeadSha = mergeHead.stdout.trim();
      mergeTargetRef =
        mergeHead.exitCode === 0 && /^[0-9a-f]{7,40}$/i.test(mergeHeadSha)
          ? mergeHeadSha
          : `origin/${deps.baseBranch}`;
      preAgentHead = await capturePreAgentHead(deps.backend, workspace, baseGuardRules, {
        preferRemoteBranch: true,
        ...(pr.headRefOid === undefined ? {} : { remoteHeadOid: pr.headRefOid }),
      });
    }

    const outcome = await resolveWithAgent(
      deps,
      config,
      pr,
      workspace,
      deps.baseBranch,
      merge.files,
    );
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });
    if (outcome.status !== "done") {
      return postUnresolved(deps, pr, deps.baseBranch, outcome);
    }
    const pathGuard: PathGuardRules | undefined = hasPathGuard
      ? {
          ...(config.allowedPaths === undefined ? {} : { allowedPaths: config.allowedPaths }),
          ...(config.forbiddenPaths === undefined ? {} : { forbiddenPaths: config.forbiddenPaths }),
          ...(mergeTargetRef === undefined ? {} : { mergeTargetRef }),
          ...(preAgentHead === undefined ? {} : { baseRef: preAgentHead }),
        }
      : undefined;
    let committed: boolean;
    try {
      committed = await commitAndPush(
        deps.backend,
        workspace,
        `merge: resolve conflicts with ${deps.baseBranch}`,
        merge.files,
        pathGuard,
        undefined,
        { signoff: config.signoff === true },
      );
    } catch (error) {
      if (
        error instanceof UnresolvedConflictError ||
        error instanceof GitCommitError ||
        error instanceof PathGuardrailError
      ) {
        const detail = redact(error.message, deps.secrets);
        const body = `Could not resolve the conflicts with \`${deps.baseBranch}\`: ${detail}`;
        await deps.host.postComment(pr.number, markedComment(body));
        return { prNumber: pr.number, state: "failed", summary: body };
      }
      throw error;
    }
    if (!committed) {
      const body = `Could not resolve the conflicts with \`${deps.baseBranch}\`: the agent made no changes.`;
      await deps.host.postComment(pr.number, markedComment(body));
      return { prNumber: pr.number, state: "failed", summary: body };
    }
  } else if (merge.status === "merged") {
    const push =
      deps.backend.pushBranch !== undefined
        ? await deps.backend.pushBranch(workspace, { branch: workspace.branch })
        : await deps.backend.exec(
            workspace,
            [
              "git",
              ...GIT_NO_HOOKS,
              "-c",
              "credential.helper=",
              "push",
              "origin",
              workspace.branch,
            ],
            { forwardEnv: GIT_NETWORK_ENV },
          );
    if (push.exitCode !== 0) {
      const detail = redact(push.stderr.trim() || push.stdout.trim(), deps.secrets);
      throw new Error(`git push failed: ${detail}`);
    }
  }

  // Whatever this pass just pushed, so the host can wait for GitHub to answer
  // about *that* commit rather than the conflicted one it replaced (TJ-1684).
  // Undefined when the branch was already current: nothing was pushed, so
  // there is no staleness to wait out.
  const pushedSha =
    merge.status === "up-to-date" ? undefined : await headSha(deps.backend, workspace);

  try {
    await deps.host.mergePr(pr.number, pushedSha);
  } catch (error) {
    // The branch itself is already in the state this feature promises (conflicts
    // resolved and pushed, or already current); only the final `gh pr merge` call
    // failed, e.g. a required check that has not finished. That real progress
    // belongs in the comment, not a silent "failed" with nothing to show for it.
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    const body =
      merge.status === "conflict"
        ? `Resolved conflicts with \`${deps.baseBranch}\` and pushed, but merging the PR failed: ${message}`
        : `The branch is up to date with \`${deps.baseBranch}\`, but merging the PR failed: ${message}`;
    await deps.host.postComment(pr.number, markedComment(body));
    return { prNumber: pr.number, state: "failed", summary: message };
  }

  const body =
    merge.status === "conflict"
      ? `Resolved conflicts with \`${deps.baseBranch}\` and merged.`
      : `Merged into \`${deps.baseBranch}\`.`;
  await deps.host.postComment(pr.number, markedComment(body));
  logger.info(`merge #${pr.number}: merged`);
  return { prNumber: pr.number, state: "responded", summary: body };
}

/** Post why conflict resolution stopped short of a merge, for every non-`done` agent outcome. */
async function postUnresolved(
  deps: RespondDeps,
  pr: OpenPr,
  baseBranch: string,
  outcome: Exclude<AgentOutcome, { status: "done" }>,
): Promise<RespondResult> {
  if (outcome.status === "blocked") {
    const questions = redact(outcome.questions, deps.secrets);
    const body = `Could not resolve the conflicts with \`${baseBranch}\` automatically:\n\n${questions}`;
    await deps.host.postComment(pr.number, markedComment(body));
    return { prNumber: pr.number, state: "blocked", summary: questions };
  }
  if (outcome.status === "failed") {
    const error = redact(outcome.error, deps.secrets);
    const body = `The factory hit an error resolving conflicts with \`${baseBranch}\`: ${error}`;
    await deps.host.postComment(pr.number, markedComment(body));
    return { prNumber: pr.number, state: "failed", summary: error };
  }
  const reason = redact(outcome.reason ?? "the agent made no changes", deps.secrets);
  const body = `Could not resolve the conflicts with \`${baseBranch}\`: ${reason}.`;
  await deps.host.postComment(pr.number, markedComment(body));
  return { prNumber: pr.number, state: "failed", summary: reason };
}

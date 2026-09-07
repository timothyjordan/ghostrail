import { randomUUID } from "node:crypto";
import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails } from "../config/schema.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type { Agent, AgentOutcome, Comment, Logger, Source, WorkItem } from "../loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
  type PrStatus,
  gitStageAllArgs,
  hasFailingCheck,
} from "../publish/githost.js";
import { type EventSink, emitEvent } from "../store/events.js";
import type { CiFixQueueStore } from "./ci-fix-queue.js";
import { resolveConflictsAndMergeSafely } from "./merge.js";
import { findExistingRunId } from "./run-id.js";
import type { RunLookup } from "./run-row.js";
import { isMergeCommand, latestTimestamp, selectNewComments } from "./select.js";
import type { WatermarkStore } from "./store.js";

/** Where the respond pass drops the human feedback for the agent to read. */
export const FEEDBACK_PATH = ".ghostrail/feedback.md";

const nullLogger: Logger = { info: () => {}, warn: () => {} };

export interface RespondDeps {
  repoPath: string;
  host: GitHost;
  backend: Backend;
  agent: Agent;
  watermarks: WatermarkStore;
  /**
   * The factory's base branch, e.g. "main". Only consulted by the
   * resolve-conflicts-and-merge flow, to know what to merge into a PR branch
   * before merging the PR itself.
   */
  baseBranch: string;
  /**
   * The configured container image, carried through to every workspace this
   * pass provisions. Without it the container backend falls back to its own
   * default (`alpine:3`), which has no git, no node, and no claude, so every
   * respond pass died on the first command it ran (TJ-1680).
   */
  image?: string;
  /** Optional tracker source; when set, the respond pass also folds in new
   * tracker (e.g. Linear) comments on the PR's issue, not just PR comments. */
  source?: Source;
  /**
   * Optional CI-fix request queue. When set, a PR a human queued (via the board
   * or dashboard's "Fix CI" button) is picked up even with no fresh comments,
   * as long as its live PR status still shows a failing check. Omitted, every
   * PR is handled exactly as it was before this queue existed.
   */
  ciFixQueue?: CiFixQueueStore;
  /** Host path to the composed Claude profile, staged into the workspace. */
  claudeProfileDir?: string;
  logger?: Logger;
  /** Optional run-event sink (the store). Omit to record nothing. */
  events?: EventSink;
  /**
   * Optional read side of the same store, used to find the row an item
   * already has so a respond pass continues it instead of opening a sibling
   * (TJ-1665). Omitted, every pass starts a row of its own.
   */
  runs?: RunLookup;
}

/** Match the issue id a branch was built for: `<prefix>/<team-number>[-slug]`. */
const ISSUE_ID_RE = /^[^/]+\/([a-z][a-z0-9]*-\d+)(?:-|$)/;

/**
 * Recover the tracker issue id (e.g. "TJ-123") from a factory branch name, or
 * undefined when the branch does not encode one (so the respond pass simply
 * skips tracker comments for it).
 */
export function extractIssueId(headBranch: string): string | undefined {
  const id = ISSUE_ID_RE.exec(headBranch)?.[1];
  return id === undefined ? undefined : id.toUpperCase();
}

export interface RespondConfig {
  /** Label that marks factory PRs, e.g. "ghostrail". */
  label: string;
  /** Bot logins whose comments are ignored. */
  selfLogins: readonly string[];
  /** Agent config for the respond prompt (its `prompt` is the respond template). */
  agent: AgentConfig;
  guardrails: Guardrails;
}

export type RespondState = "responded" | "blocked" | "noop" | "failed";

export interface RespondResult {
  prNumber: number;
  state: RespondState;
  summary?: string;
}

/**
 * Whether a queued CI-fix request is still worth attempting this tick, and the
 * live status that made that call, when it is.
 */
interface CiFixRequest {
  actionable: boolean;
  status?: PrStatus;
}

const NOT_ACTIONABLE: CiFixRequest = { actionable: false };

/** Render fresh human comments into the feedback document the agent reads. */
export function renderFeedback(comments: readonly PrComment[]): string {
  const blocks = comments.map((c) => `> from @${c.author} at ${c.createdAt}\n\n${c.body.trim()}`);
  return `# New feedback to address\n\n${blocks.join("\n\n---\n\n")}\n`;
}

/**
 * The failing checks on a queued PR, rendered into the same feedback document
 * `renderFeedback` writes to. One line per check: its name, its conclusion, and
 * its URL when it has one. Checks that are not failing (per {@link
 * hasFailingCheck}'s rule) are omitted; a caller only calls this once it has
 * already confirmed at least one check qualifies.
 */
export function renderCiFailureFeedback(status: PrStatus): string {
  const failing = status.checks.filter(
    (check) => check.conclusion !== undefined && check.conclusion !== "success",
  );
  const lines = failing.map((check) => {
    const url = check.url === undefined ? "" : ` (${check.url})`;
    return `- ${check.name}: ${check.conclusion}${url}`;
  });
  return `# CI failure to fix\n\nThe following checks failed on this PR:\n\n${lines.join("\n")}\n`;
}

/** The failing check names, for the announcement comment and log lines. */
function failingCheckNames(status: PrStatus): string[] {
  return status.checks
    .filter((check) => check.conclusion !== undefined && check.conclusion !== "success")
    .map((check) => check.name);
}

/**
 * The comment ghostrail posts (to the PR, and to the tracker issue when one is
 * known) when it picks up a queued CI-fix request, before it runs the agent.
 * Always carries the marker (via {@link markedComment} for GitHub, and
 * automatically for the tracker via `Source.comment`), so it reads as the
 * "already being handled" notice the human clicking "Fix CI" is for: nobody
 * needs to also leave a comment asking for the same fix.
 */
export function ciFixAnnouncement(status: PrStatus): string {
  const names = failingCheckNames(status).join(", ");
  return `Attempting a fix for the failing CI check(s): ${names}.`;
}

/**
 * The PR comment for a respond pass that changed nothing. Same reasoning as the
 * loop's noop comment: the reason is the only account anyone gets of why the
 * feedback produced no change, so it goes in the comment when there is one.
 */
function noopComment(reason: string | undefined): string {
  const opening = "No changes were needed for the latest feedback.";
  return reason === undefined ? opening : `${opening}\n\n${reason}`;
}

/** Comment body ghostrail posts, always carrying the marker so it never re-reads its own. */
export function markedComment(body: string): string {
  return `${body}\n\n${GHOSTRAIL_MARKER}`;
}

/**
 * The respond pass: for every open factory PR, act only on human comments newer
 * than the per-PR watermark that do not carry the ghostrail marker (so it never
 * acts on its own). A PR whose fresh comments ask the factory to resolve
 * conflicts and merge (see {@link isMergeCommand}) is routed to that flow
 * instead of the ordinary one; every other PR gets its new feedback handed to
 * the agent, and — on a successful change — committed, pushed to the same
 * branch, and summarized in a comment. The ordinary flow never opens a new PR
 * and never merges. The watermark advances once a PR's new comments have been
 * handled, on every path (success, blocked, or failed).
 */
export async function respondTick(
  deps: RespondDeps,
  config: RespondConfig,
): Promise<RespondResult[]> {
  const logger = deps.logger ?? nullLogger;
  const prs = await deps.host.listOpenPrs(config.label);
  logger.info(`respond: ${prs.length} open ${config.label} PR(s)`);

  // A PR that closed or merged since it was queued can never be picked up
  // through the loop below (it iterates `prs`, which is already open-only), so
  // its entry would otherwise wait forever.
  if (deps.ciFixQueue !== undefined) {
    await sweepCiFixQueue(deps.ciFixQueue, prs, logger);
  }

  // Fresh comments and any queued CI-fix request are read once per PR, up
  // front, so the merge-command check below and the flow it dispatches to
  // never re-fetch or re-filter them.
  const withFresh = await mapWithConcurrency(prs, config.guardrails.concurrency, async (pr) => ({
    pr,
    fresh: await freshCommentsFor(deps, config, pr, logger),
    ci: await resolveCiFixRequest(deps, pr, logger),
  }));

  const mergeRequests = withFresh.filter(({ fresh }) => fresh.some((c) => isMergeCommand(c.body)));
  const normal = withFresh.filter(({ fresh }) => !fresh.some((c) => isMergeCommand(c.body)));

  // Merge requests are pipelined one at a time regardless of the configured
  // concurrency: two of them racing the same base branch would only worsen the
  // conflict situation this feature exists to fix.
  const mergeResults = await mapWithConcurrency(mergeRequests, 1, ({ pr, fresh }) =>
    resolveConflictsAndMergeSafely(deps, config, pr, fresh, logger),
  );
  // Same helper the fix loop and triage use, on the same guardrail. Each PR is
  // an independent agent run of comparable cost and duration, so a sequential
  // pass took as long as the sum of them, and this is the pass a human is most
  // likely to be waiting on: it exists to answer review comments.
  const normalResults = await mapWithConcurrency(
    normal,
    config.guardrails.concurrency,
    ({ pr, fresh, ci }) => respondToPrSafely(deps, config, pr, fresh, ci, logger),
  );

  const byNumber = new Map(
    [...mergeResults, ...normalResults].map((result) => [result.prNumber, result] as const),
  );
  return prs
    .map((pr) => byNumber.get(pr.number))
    .filter((result): result is RespondResult => result !== undefined);
}

/**
 * The human comments a PR's next respond pass should act on: PR comments plus
 * (when a tracker source is wired in) new comments on the issue the PR's
 * branch encodes, filtered to fresh, non-self, unmarked ones.
 */
async function freshCommentsFor(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  logger: Logger,
): Promise<PrComment[]> {
  const prComments = await deps.host.listComments(pr.number);
  const trackerComments = await listTrackerComments(deps, pr, logger);
  const comments = [...prComments, ...trackerComments];
  const since = await deps.watermarks.get(pr.number);
  return selectNewComments(comments, {
    selfLogins: config.selfLogins,
    marker: GHOSTRAIL_MARKER,
    ...(since === undefined ? {} : { since }),
  });
}

/** Drop any queued PR number that is no longer open; best-effort, never throws. */
async function sweepCiFixQueue(
  queue: CiFixQueueStore,
  prs: readonly OpenPr[],
  logger: Logger,
): Promise<void> {
  const open = new Set(prs.map((pr) => pr.number));
  try {
    const queued = await queue.list();
    await Promise.all(queued.filter((n) => !open.has(n)).map((n) => queue.remove(n)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond: could not sweep the CI-fix queue: ${message}`);
  }
}

/**
 * Whether `pr` has a queued CI-fix request worth attempting this tick.
 *
 * A request that cannot be confirmed (the queue itself, or the live PR status,
 * could not be read) is treated as not actionable for this tick and left
 * queued for the next one — never dropped on an error that might be transient.
 * A request that can be confirmed but whose checks are no longer failing is
 * dequeued immediately: there is nothing left to attempt.
 */
async function resolveCiFixRequest(
  deps: RespondDeps,
  pr: OpenPr,
  logger: Logger,
): Promise<CiFixRequest> {
  if (deps.ciFixQueue === undefined) return NOT_ACTIONABLE;

  let queued: boolean;
  try {
    queued = await deps.ciFixQueue.has(pr.number);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond #${pr.number}: could not read the CI-fix queue: ${message}`);
    return NOT_ACTIONABLE;
  }
  if (!queued) return NOT_ACTIONABLE;

  let status: PrStatus;
  try {
    status = await deps.host.getPrStatus(pr.number);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond #${pr.number}: could not check CI status for a queued fix: ${message}`);
    return NOT_ACTIONABLE;
  }
  if (!hasFailingCheck(status.checks)) {
    try {
      await deps.ciFixQueue.remove(pr.number);
    } catch {
      // best-effort
    }
    return NOT_ACTIONABLE;
  }
  return { actionable: true, status };
}

/**
 * Announce a CI-fix attempt on the PR and, when the branch resolves to a
 * tracker issue and a source is configured, on that issue too. Both carry the
 * ghostrail marker (the GitHub one explicitly, the tracker one automatically),
 * so a later tick's `selectNewComments` still ignores them as its own, and a
 * human sees the fix is already in flight before leaving a duplicate request.
 * The tracker post is best-effort, matching `listTrackerComments`; the GitHub
 * post is not, since it is the announcement that matters most for this PR.
 */
async function announceCiFix(
  deps: RespondDeps,
  pr: OpenPr,
  status: PrStatus,
  logger: Logger,
): Promise<void> {
  const body = ciFixAnnouncement(status);
  await deps.host.postComment(pr.number, markedComment(body));

  if (deps.source === undefined) return;
  const issueId = extractIssueId(pr.headBranch);
  if (issueId === undefined) return;
  try {
    await deps.source.comment({ id: issueId, title: `issue ${issueId}`, url: pr.url }, body);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `respond #${pr.number}: could not post the CI-fix announcement to ${issueId}: ${message}`,
    );
  }
}

/**
 * `respondToPr`, guaranteed not to throw.
 *
 * `mapWithConcurrency` has no error handling by design, so one rejection would
 * reject the whole batch and abandon the siblings already in flight. The fix
 * loop meets that contract by having `runItem` catch everything; respond has to
 * meet it too. One PR whose host lookup fails is one failed result, not a dead
 * pass.
 */
async function respondToPrSafely(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  fresh: readonly PrComment[],
  ci: CiFixRequest,
  logger: Logger,
): Promise<RespondResult> {
  try {
    return await respondToPr(deps, config, pr, fresh, ci, logger);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond #${pr.number}: ${message}`);
    return { prNumber: pr.number, state: "failed", summary: message };
  }
}

/**
 * New tracker (e.g. Linear) comments on the issue a PR was opened for, or an
 * empty list when there is no source or the branch encodes no issue id.
 * Best-effort: a lookup failure logs and yields nothing rather than failing the
 * whole PR (its GitHub comments are still handled).
 */
async function listTrackerComments(
  deps: RespondDeps,
  pr: OpenPr,
  logger: Logger,
): Promise<Comment[]> {
  if (deps.source === undefined) return [];
  const issueId = extractIssueId(pr.headBranch);
  if (issueId === undefined) return [];
  try {
    return await deps.source.listComments({ id: issueId, title: `issue ${issueId}`, url: pr.url });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `respond #${pr.number}: could not read tracker comments for ${issueId}: ${message}`,
    );
    return [];
  }
}

async function respondToPr(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  fresh: readonly PrComment[],
  ci: CiFixRequest,
  logger: Logger,
): Promise<RespondResult> {
  if (fresh.length === 0 && !ci.actionable) {
    return { prNumber: pr.number, state: "noop" };
  }

  // The row this PR already has, if any: a respond pass is more work on the
  // item that row is about, not a new item (TJ-1665).
  const existingRunId = await findExistingRunId(deps, pr, logger);
  const runId = existingRunId ?? randomUUID();
  const item: WorkItem = {
    id: `PR-${pr.number}`,
    title: `respond to PR #${pr.number}`,
    url: pr.url,
  };

  let workspace: Workspace | undefined;
  try {
    // Only when there is no row yet. Re-emitting `claimed` onto an existing
    // one would overwrite the item's real id and title with respond's own,
    // and `pr_opened` would rewrite fields with the values they already hold.
    if (existingRunId === undefined) {
      await emitEvent(deps.events, {
        type: "claimed",
        runId,
        ts: Date.now(),
        itemId: item.id,
        title: item.title,
        url: item.url,
      });
      await emitEvent(deps.events, {
        type: "pr_opened",
        runId,
        ts: Date.now(),
        prNumber: pr.number,
        prUrl: pr.url,
      });
    }

    if (ci.actionable && ci.status !== undefined) {
      await announceCiFix(deps, pr, ci.status, logger);
    }

    workspace = await deps.backend.provision({
      repoPath: deps.repoPath,
      baseBranch: pr.headBranch,
      branch: pr.headBranch,
      mode: "attach",
      ...(deps.image === undefined ? {} : { image: deps.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });
    // Only a section for what actually applies: a queued PR with no fresh
    // comments (the common case) gets just the CI section, not an empty
    // "New feedback to address" heading with nothing under it.
    const sections: string[] = [];
    if (fresh.length > 0) sections.push(renderFeedback(fresh));
    if (ci.actionable && ci.status !== undefined) sections.push(renderCiFailureFeedback(ci.status));
    await writeWorkspaceFile(deps.backend, workspace, FEEDBACK_PATH, sections.join("\n"));

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
    });
    // Respond recorded no cost at all until now, so a pass spent money that
    // never showed up anywhere. On a continued row it adds to the item's
    // running total (TJ-1665), which is what makes that total mean "what this
    // item has cost" rather than "what its last agent run cost".
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });
    const result = await routeRespond(deps, pr, workspace, outcome, logger);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && result.summary !== undefined
        ? { error: result.summary }
        : {}),
      ...(result.state !== "failed" && result.summary !== undefined
        ? { summary: result.summary }
        : {}),
    });

    const mark = latestTimestamp(fresh);
    if (mark !== undefined) await deps.watermarks.set(pr.number, mark);
    // Only once this attempt actually reached a terminal outcome: an entry
    // left behind by a thrown error below is retried next tick, the same way
    // a fetch failure in `resolveCiFixRequest` leaves it queued rather than
    // dropping a request nothing was ever attempted for.
    if (ci.actionable && deps.ciFixQueue !== undefined) {
      try {
        await deps.ciFixQueue.remove(pr.number);
      } catch {
        // best-effort
      }
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond #${pr.number}: errored: ${message}`);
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

async function routeRespond(
  deps: RespondDeps,
  pr: OpenPr,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
): Promise<RespondResult> {
  switch (outcome.status) {
    case "blocked":
      await deps.host.postComment(pr.number, markedComment(outcome.questions));
      return { prNumber: pr.number, state: "blocked", summary: outcome.questions };

    case "failed":
      await deps.host.postComment(
        pr.number,
        markedComment(`The factory hit an error addressing the latest feedback: ${outcome.error}`),
      );
      return { prNumber: pr.number, state: "failed", summary: outcome.error };

    case "noop":
      await deps.host.postComment(pr.number, markedComment(noopComment(outcome.reason)));
      return { prNumber: pr.number, state: "noop" };

    case "done": {
      const committed = await commitAndPush(
        deps.backend,
        workspace,
        "respond: address review feedback",
      );
      if (!committed) {
        await deps.host.postComment(
          pr.number,
          markedComment("No changes were needed for the latest feedback."),
        );
        return { prNumber: pr.number, state: "noop" };
      }
      await deps.host.postComment(pr.number, markedComment(outcome.summary));
      logger.info(`respond #${pr.number}: pushed an update`);
      return { prNumber: pr.number, state: "responded", summary: outcome.summary };
    }
  }
}

/**
 * Commit (with `message`) and push the workspace's changes to its branch.
 * Returns false if there was nothing to commit. Shared with the
 * resolve-conflicts-and-merge flow, where `message` names the merge rather
 * than the feedback that prompted it, and a conflicted merge's resolution is
 * committed the same way an ordinary feedback change is: stage everything but
 * the scratch dir, then commit.
 */
export async function commitAndPush(
  backend: Backend,
  workspace: Workspace,
  message: string,
): Promise<boolean> {
  for (const args of gitStageAllArgs()) {
    const staged = await backend.exec(workspace, ["git", ...args]);
    if (staged.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${staged.stderr.trim() || staged.stdout.trim()}`,
      );
    }
  }
  const commit = await backend.exec(workspace, ["git", "commit", "-m", message]);
  if (commit.exitCode !== 0) return false;
  const push = await backend.exec(workspace, ["git", "push", "origin", workspace.branch]);
  if (push.exitCode !== 0) {
    throw new Error(`git push failed: ${push.stderr.trim() || push.stdout.trim()}`);
  }
  return true;
}

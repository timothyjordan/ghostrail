import { randomUUID } from "node:crypto";
import { writeWorkspaceFile } from "../backend/fs.js";
import type { Workspace } from "../backend/types.js";
import type { ReviewGateConfig } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import { type RunBudget, createRunBudget } from "../loop/budget.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type { AgentOutcome, Comment, Logger, WorkItem } from "../loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  NON_FAILING_CONCLUSIONS,
  type OpenPr,
  type PrComment,
  type PrReviewFinding,
  type PrStatus,
  hasFailingCheck,
} from "../publish/githost.js";
import {
  type PathGuardRules,
  PathGuardrailError,
  capturePreAgentHead,
} from "../publish/path-guard.js";
import { redactSecrets } from "../secrets/redact.js";
import { emitEvent } from "../store/events.js";
import type { CiFixQueueStore } from "./ci-fix-queue.js";
import {
  GREEN_GATE_ESCALATED_MARKER,
  GREEN_GATE_READY_MARKER,
  evaluateGreenGate,
  matchesConfiguredReviewer,
  renderGreenGateEscalatedComment,
  renderGreenGateFeedback,
  renderGreenGateReadyComment,
} from "./green-gate.js";
import { resolveConflictsAndMergeSafely } from "./merge.js";
import { findExistingRunId } from "./run-id.js";
import { isMergeCommand, latestTimestamp, selectNewComments } from "./select.js";
import {
  type CommitOptions,
  FEEDBACK_PATH,
  GitCommitError,
  type RespondConfig,
  type RespondDeps,
  type RespondResult,
  type RespondState,
  UnresolvedConflictError,
  commitAndPush,
  markedComment,
} from "./shared.js";

export {
  type CommitOptions,
  FEEDBACK_PATH,
  GitCommitError,
  UnresolvedConflictError,
  commitAndPush,
  markedComment,
  type RespondConfig,
  type RespondDeps,
  type RespondResult,
  type RespondState,
};

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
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
  const blocks = comments.map((c) => {
    const lineNum = c.line ?? c.originalLine;
    const location =
      c.path === undefined
        ? ""
        : lineNum === undefined
          ? ` on \`${c.path}\``
          : ` on \`${c.path}:${lineNum}\``;
    const header = `> from @${c.author} at ${c.createdAt}${location}`;
    const hunk =
      c.diffHunk !== undefined && c.diffHunk.trim().length > 0
        ? `\n\n\`\`\`diff\n${c.diffHunk.trim()}\n\`\`\``
        : "";
    return `${header}${hunk}\n\n${c.body.trim()}`;
  });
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
    (check) => check.conclusion !== undefined && !NON_FAILING_CONCLUSIONS.has(check.conclusion),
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
    .filter(
      (check) => check.conclusion !== undefined && !NON_FAILING_CONCLUSIONS.has(check.conclusion),
    )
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
  if (deps.lock !== undefined) {
    const acquired = await deps.lock.acquire();
    if (!acquired) {
      logger.warn("another tick holds the lock; skipping");
      return [];
    }
  }
  try {
    return await respondTickUnlocked(deps, config, logger);
  } finally {
    if (deps.lock !== undefined) {
      await deps.lock.release();
    }
  }
}

async function respondTickUnlocked(
  deps: RespondDeps,
  config: RespondConfig,
  logger: Logger,
): Promise<RespondResult[]> {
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
  // never re-fetch or re-filter them. Isolate per-PR discovery failures so one
  // broken PR lookup never aborts the entire tick.
  type PrDiscovery =
    | { ok: true; pr: OpenPr; fresh: PrComment[]; ci: CiFixRequest }
    | { ok: false; result: RespondResult };
  const discovered: PrDiscovery[] = await mapWithConcurrency(
    prs,
    config.guardrails.concurrency,
    async (pr): Promise<PrDiscovery> => {
      try {
        return {
          ok: true,
          pr,
          fresh: await freshCommentsFor(deps, config, pr, logger),
          ci: await resolveCiFixRequest(deps, pr, logger),
        };
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        const message = redact(rawMessage, deps.secrets);
        logger.warn(`respond #${pr.number}: ${message}`);
        return {
          ok: false,
          result: { prNumber: pr.number, state: "failed", summary: message },
        };
      }
    },
  );
  const discoveryFailures = discovered
    .filter((entry): entry is Extract<PrDiscovery, { ok: false }> => !entry.ok)
    .map((entry) => entry.result);
  const withFresh = discovered.filter(
    (entry): entry is Extract<PrDiscovery, { ok: true }> => entry.ok,
  );

  const budget = createRunBudget(
    config.guardrails.maxCostUsdPerRun,
    config.guardrails.budgetUsdPerItem,
  );
  const maxItems =
    Number.isFinite(config.guardrails.maxItemsPerRun) && config.guardrails.maxItemsPerRun >= 0
      ? Math.floor(config.guardrails.maxItemsPerRun)
      : Number.POSITIVE_INFINITY;

  const mergeRequests = withFresh.filter(({ fresh }) => fresh.some((c) => isMergeCommand(c.body)));
  const normal = withFresh.filter(({ fresh }) => !fresh.some((c) => isMergeCommand(c.body)));
  const directNormal = normal.filter(({ fresh, ci }) => fresh.length > 0 || ci.actionable);
  const greenGateOnly =
    config.review !== undefined
      ? normal.filter(({ fresh, ci }) => fresh.length === 0 && !ci.actionable)
      : [];
  const normalNoop =
    config.review === undefined
      ? normal.filter(({ fresh, ci }) => fresh.length === 0 && !ci.actionable)
      : [];

  let agentRunsStarted = 0;
  let deferredByCap = 0;
  const tryClaimAgentSlot = (): boolean => {
    if (agentRunsStarted >= maxItems) {
      deferredByCap += 1;
      return false;
    }
    agentRunsStarted += 1;
    return true;
  };

  // Charge any agent run invoked during conflict resolution in merge passes.
  const budgetedMergeDeps: RespondDeps = {
    ...deps,
    agent: {
      run: async (ctx) => {
        const outcome = await deps.agent.run(ctx);
        budget.charge(outcome.costUsd);
        return outcome;
      },
    },
  };

  // Merge requests are pipelined one at a time regardless of the configured
  // concurrency: two of them racing the same base branch would only worsen the
  // conflict situation this feature exists to fix.
  const mergeResults = await mapWithConcurrency(mergeRequests, 1, async ({ pr, fresh }) => {
    if (budget.exhausted()) {
      logger.info(
        `respond #${pr.number}: run budget of $${config.guardrails.maxCostUsdPerRun} reached ($${budget.spentUsd().toFixed(2)} spent), leaving merge for the next tick`,
      );
      return undefined;
    }
    if (!tryClaimAgentSlot()) {
      return undefined;
    }
    return resolveConflictsAndMergeSafely(budgetedMergeDeps, config, pr, fresh, logger);
  });
  // Prioritize PRs with fresh human comments or queued CI fixes ahead of
  // green-gate-only PRs so cheap status checks never starve human feedback.
  const directResults = await mapWithConcurrency(
    directNormal,
    config.guardrails.concurrency,
    ({ pr, fresh, ci }) =>
      respondToPrSafely(deps, config, pr, fresh, ci, logger, budget, tryClaimAgentSlot),
  );
  // Cheap green-gate status checks (pending/green/escalated) always run without
  // consuming an item slot; only green-gate `needs_fix` agent runs consume a slot.
  const greenGateResults = await mapWithConcurrency(
    greenGateOnly,
    config.guardrails.concurrency,
    ({ pr, fresh, ci }) =>
      respondToPrSafely(deps, config, pr, fresh, ci, logger, budget, tryClaimAgentSlot),
  );
  if (deferredByCap > 0) {
    logger.info(
      `respond: max_items_per_run (${maxItems}) reached, deferring ${deferredByCap} PR(s) to the next tick`,
    );
  }
  const noopResults: RespondResult[] = normalNoop.map(({ pr }) => ({
    prNumber: pr.number,
    state: "noop",
  }));

  const allResults = [
    ...discoveryFailures,
    ...mergeResults.filter((r): r is RespondResult => r !== undefined),
    ...directResults.filter((r): r is RespondResult => r !== undefined),
    ...greenGateResults.filter((r): r is RespondResult => r !== undefined),
    ...noopResults,
  ];
  const byNumber = new Map(allResults.map((result) => [result.prNumber, result] as const));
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
  const prComments = (await deps.host.listComments(pr.number)).map((c) =>
    c.kind !== undefined
      ? c
      : c.path !== undefined
        ? { ...c, kind: "inline" as const }
        : { ...c, kind: "conversation" as const },
  );
  const inlineComments = ((await deps.host.listReviewComments?.(pr.number)) ?? []).map((c) =>
    c.kind === "inline" ? c : { ...c, kind: "inline" as const },
  );
  const trackerComments: PrComment[] = (await listTrackerComments(deps, pr, logger)).map((c) => ({
    ...c,
    kind: "tracker" as const,
  }));
  const comments = [...prComments, ...inlineComments, ...trackerComments];
  const since = await deps.watermarks.get(pr.number);
  return selectNewComments(comments, {
    selfLogins: config.selfLogins,
    marker: GHOSTRAIL_MARKER,
    ...(since === undefined ? {} : { since }),
    ...(config.allowedAssociations === undefined
      ? {}
      : { allowedAssociations: config.allowedAssociations }),
    ...(config.allowedAuthors === undefined ? {} : { allowedAuthors: config.allowedAuthors }),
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
  budget: RunBudget,
  tryClaimAgentSlot: () => boolean,
): Promise<RespondResult | undefined> {
  try {
    return await respondToPr(deps, config, pr, fresh, ci, logger, budget, tryClaimAgentSlot);
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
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
  budget: RunBudget,
  tryClaimAgentSlot: () => boolean,
): Promise<RespondResult | undefined> {
  if (fresh.length === 0 && !ci.actionable) {
    if (config.review !== undefined) {
      return runGreenGateForPr(deps, config, config.review, pr, logger, budget, tryClaimAgentSlot);
    }
    return { prNumber: pr.number, state: "noop" };
  }

  if (budget.exhausted()) {
    logger.info(
      `respond #${pr.number}: run budget of $${config.guardrails.maxCostUsdPerRun} reached ($${budget.spentUsd().toFixed(2)} spent), leaving it for the next tick`,
    );
    return undefined;
  }
  if (!tryClaimAgentSlot()) {
    return undefined;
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
      repoPath: deps.repoSource ?? deps.repoPath,
      baseBranch: pr.headBranch,
      branch: pr.headBranch,
      mode: "attach",
      ...(deps.repoSource === undefined ? {} : { clone: true }),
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
    // Only a section for what actually applies: a queued PR with no fresh
    // comments (the common case) gets just the CI section, not an empty
    // "New feedback to address" heading with nothing under it.
    const sections: string[] = [];
    if (fresh.length > 0) sections.push(renderFeedback(fresh));
    if (ci.actionable && ci.status !== undefined) sections.push(renderCiFailureFeedback(ci.status));
    await writeWorkspaceFile(deps.backend, workspace, FEEDBACK_PATH, sections.join("\n"));

    const preAgentHead = await capturePreAgentHead(
      deps.backend,
      workspace,
      buildPathGuard(config),
      {
        preferRemoteBranch: true,
        ...(pr.headRefOid === undefined ? {} : { remoteHeadOid: pr.headRefOid }),
      },
    );

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
      passKind: "respond",
    });
    budget.charge(outcome.costUsd);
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
    const result = await routeRespond(
      deps,
      config,
      pr,
      workspace,
      outcome,
      logger,
      fresh,
      ci.actionable,
      preAgentHead,
    );
    const summary = result.summary === undefined ? undefined : redact(result.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && summary !== undefined ? { error: summary } : {}),
      ...(result.state !== "failed" && summary !== undefined ? { summary } : {}),
    });

    if (result.state === "responded" && config.ack === true && fresh.length > 0) {
      await acknowledgeHandledComments(deps, pr, fresh, logger);
    }

    if (result.state === "responded" && deps.greenGateStore !== undefined) {
      const now = (deps.now ?? (() => new Date().toISOString()))();
      await deps.greenGateStore.set(pr.number, {
        fixAttempts: 0,
        lastPushAt: now,
        notifiedGreen: false,
        notifiedEscalated: false,
      });
    }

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
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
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

/**
 * Evaluate and execute the automated green-gate PR loop for an open PR when no
 * higher-priority human comment or manual CI-fix request is pending.
 */
async function runGreenGateForPr(
  deps: RespondDeps,
  config: RespondConfig,
  reviewConfig: ReviewGateConfig,
  pr: OpenPr,
  logger: Logger,
  budget: RunBudget,
  tryClaimAgentSlot: () => boolean,
): Promise<RespondResult | undefined> {
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const status = await deps.host.getPrStatus(pr.number);
  const prComments = await deps.host.listComments(pr.number);
  const inlineComments = (await deps.host.listReviewComments?.(pr.number)) ?? [];
  const formalReviews = (await deps.host.listPrReviews?.(pr.number)) ?? [];

  const selfLogins = new Set(config.selfLogins.map((login) => login.toLowerCase()));
  const isSelfComment = (c: PrComment): boolean =>
    selfLogins.size > 0 && selfLogins.has(c.author.toLowerCase());
  const hasReadyMarker = prComments.some(
    (c) => isSelfComment(c) && c.body.includes(GREEN_GATE_READY_MARKER),
  );
  const hasEscalatedMarker = prComments.some(
    (c) => isSelfComment(c) && c.body.includes(GREEN_GATE_ESCALATED_MARKER),
  );

  const stored = await deps.greenGateStore?.get(pr.number);
  const currentState = stored ?? {
    fixAttempts: 0,
    lastPushAt: now,
    notifiedGreen: hasReadyMarker,
    notifiedEscalated: hasEscalatedMarker,
  };
  if (stored === undefined && deps.greenGateStore !== undefined) {
    await deps.greenGateStore.set(pr.number, currentState);
  }

  const alreadyNotifiedGreen = currentState.notifiedGreen || hasReadyMarker;
  const alreadyEscalated = currentState.notifiedEscalated || hasEscalatedMarker;

  const reviewerComments: PrReviewFinding[] = [...prComments, ...inlineComments]
    .filter(
      (c) =>
        !c.body.includes(GHOSTRAIL_MARKER) &&
        reviewConfig.reviewers.length > 0 &&
        matchesConfiguredReviewer(c.author, reviewConfig.reviewers),
    )
    .map((c) => ({
      author: c.author,
      body: c.body,
      createdAt: c.createdAt,
      state: "commented" as const,
    }));

  const reviewerFindings: PrReviewFinding[] = [...formalReviews, ...reviewerComments];

  const decision = evaluateGreenGate({
    config: reviewConfig,
    status,
    reviewerFindings,
    lastPushAt: currentState.lastPushAt,
    now,
    fixAttempts: currentState.fixAttempts,
    alreadyNotifiedGreen,
  });

  if (decision.state === "pending") {
    logger.info(`respond #${pr.number}: green-gate pending (${decision.reason})`);
    return { prNumber: pr.number, state: "noop" };
  }

  if (decision.state === "green") {
    if (!alreadyNotifiedGreen) {
      if (reviewConfig.openAsDraftUntilGreen && status.isDraft !== false) {
        await deps.host.markPrReady?.(pr.number);
      }
      if (reviewConfig.notifyAssignee !== undefined) {
        await deps.host.requestReviewers?.(pr.number, [reviewConfig.notifyAssignee]);
      }
      await deps.host.postComment(pr.number, renderGreenGateReadyComment(reviewConfig));
      await deps.greenGateStore?.set(pr.number, {
        ...currentState,
        notifiedGreen: true,
      });
      logger.info(`respond #${pr.number}: green-gate passed; marked ready and notified human`);
    }
    return { prNumber: pr.number, state: "noop" };
  }

  if (decision.state === "escalated") {
    if (!alreadyEscalated) {
      await deps.host.postComment(
        pr.number,
        redact(
          renderGreenGateEscalatedComment(
            decision.attempts,
            decision.failingChecks,
            decision.reviewFindings,
          ),
          deps.secrets,
        ),
      );
      if (reviewConfig.notifyAssignee !== undefined) {
        await deps.host.requestReviewers?.(pr.number, [reviewConfig.notifyAssignee]);
      }
      await deps.greenGateStore?.set(pr.number, {
        ...currentState,
        notifiedEscalated: true,
      });
      const existingRunId = await findExistingRunId(deps, pr, logger);
      if (existingRunId !== undefined) {
        await emitEvent(deps.events, {
          type: "outcome",
          runId: existingRunId,
          ts: Date.now(),
          state: "escalated",
          summary: `Green-gate escalated after ${decision.attempts} auto-fix attempt(s).`,
        });
      }
      logger.warn(
        `respond #${pr.number}: green-gate escalated after ${decision.attempts} attempts`,
      );
    }
    return {
      prNumber: pr.number,
      state: "failed",
      summary: `green-gate escalated after ${decision.attempts} attempt(s)`,
    };
  }

  // decision.state === "needs_fix"
  if (budget.exhausted()) {
    logger.info(
      `respond #${pr.number}: run budget of $${config.guardrails.maxCostUsdPerRun} reached ($${budget.spentUsd().toFixed(2)} spent), leaving green-gate fix for the next tick`,
    );
    return undefined;
  }
  if (!tryClaimAgentSlot()) {
    return undefined;
  }

  const existingRunId = await findExistingRunId(deps, pr, logger);
  const runId = existingRunId ?? randomUUID();
  const item: WorkItem = {
    id: `PR-${pr.number}`,
    title: `green-gate fix for PR #${pr.number}`,
    url: pr.url,
  };

  let workspace: Workspace | undefined;
  try {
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

    workspace = await deps.backend.provision({
      repoPath: deps.repoSource ?? deps.repoPath,
      baseBranch: pr.headBranch,
      branch: pr.headBranch,
      mode: "attach",
      ...(deps.repoSource === undefined ? {} : { clone: true }),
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

    const feedback = renderGreenGateFeedback(decision.failingChecks, decision.reviewFindings);
    await writeWorkspaceFile(deps.backend, workspace, FEEDBACK_PATH, feedback);

    const preAgentHead = await capturePreAgentHead(
      deps.backend,
      workspace,
      buildPathGuard(config),
      {
        preferRemoteBranch: true,
        ...(pr.headRefOid === undefined ? {} : { remoteHeadOid: pr.headRefOid }),
      },
    );

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
      passKind: "respond",
    });
    budget.charge(outcome.costUsd);

    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    const nextAttempts = currentState.fixAttempts + 1;
    let result: RespondResult | undefined;
    if (outcome.status === "done") {
      if (deps.gate !== undefined && (config.gateCommands?.length ?? 0) > 0) {
        const gateResult = await deps.gate.run({
          backend: deps.backend,
          workspace,
          commands: config.gateCommands ?? [],
          timeoutMs: config.guardrails.timeoutMs,
          ...(deps.secrets === undefined ? {} : { secrets: deps.secrets }),
        });
        if (!gateResult.passed) {
          await deps.greenGateStore?.set(pr.number, {
            ...currentState,
            fixAttempts: nextAttempts,
          });
          logger.warn(`respond #${pr.number}: green-gate fix failed local gate`);
          result = {
            prNumber: pr.number,
            state: "failed",
            summary: "green-gate fix failed local gate",
          };
        }
      }

      if (result === undefined) {
        let committed = false;
        let commitError: string | undefined;
        const pathGuard = buildPathGuard(config, preAgentHead);
        try {
          committed = await commitAndPush(
            deps.backend,
            workspace,
            "respond: fix CI and automated review findings",
            [],
            pathGuard,
            ["Ghostrail-Pass: respond", "Feedback-Source: automated"],
            { signoff: config.signoff === true },
          );
        } catch (error) {
          if (
            error instanceof GitCommitError ||
            error instanceof UnresolvedConflictError ||
            error instanceof PathGuardrailError
          ) {
            commitError = redact(error.message, deps.secrets);
            await deps.greenGateStore?.set(pr.number, {
              ...currentState,
              fixAttempts: nextAttempts,
            });
            logger.warn(`respond #${pr.number}: green-gate fix could not commit: ${commitError}`);
          } else {
            throw error;
          }
        }
        if (commitError !== undefined) {
          result = { prNumber: pr.number, state: "failed", summary: commitError };
        } else {
          await deps.greenGateStore?.set(pr.number, {
            fixAttempts: nextAttempts,
            lastPushAt: (deps.now ?? (() => new Date().toISOString()))(),
            notifiedGreen: false,
            notifiedEscalated: false,
          });
          if (!committed) {
            result = { prNumber: pr.number, state: "noop" };
          } else {
            const summary = redact(outcome.summary, deps.secrets);
            logger.info(`respond #${pr.number}: pushed green-gate fix attempt ${nextAttempts}`);
            result = { prNumber: pr.number, state: "responded", summary };
          }
        }
      }
    } else {
      await deps.greenGateStore?.set(pr.number, {
        ...currentState,
        fixAttempts: nextAttempts,
      });
      result = await routeRespond(deps, config, pr, workspace, outcome, logger);
    }

    const summary = result.summary === undefined ? undefined : redact(result.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && summary !== undefined ? { error: summary } : {}),
      ...(result.state !== "failed" && summary !== undefined ? { summary } : {}),
    });
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`respond #${pr.number}: green-gate fix errored: ${message}`);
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

function buildPathGuard(config: RespondConfig, preAgentHead?: string): PathGuardRules | undefined {
  if (config.allowedPaths === undefined && config.forbiddenPaths === undefined) {
    return undefined;
  }
  return {
    ...(config.allowedPaths === undefined ? {} : { allowedPaths: config.allowedPaths }),
    ...(config.forbiddenPaths === undefined ? {} : { forbiddenPaths: config.forbiddenPaths }),
    ...(preAgentHead === undefined ? {} : { baseRef: preAgentHead }),
  };
}

/**
 * Post a marked response back to the PR.
 * - Single inline thread with no non-inline feedback: reply in-thread with the
 *   full marked body (falling back to a top-level comment if unsupported/failed).
 * - Multiple inline threads or mixed inline + conversation/tracker/CI feedback:
 *   post the full marked body once as a top-level PR comment, and post a short
 *   marked acknowledgment in each inline thread so reviewers are not spammed
 *   with N identical copies of the full summary.
 */
async function postRespondReply(
  deps: RespondDeps,
  pr: OpenPr,
  fresh: readonly PrComment[],
  ciActionable: boolean,
  body: string,
  logger: Logger,
  inlineShortAck = "See the latest PR comment for details.",
): Promise<void> {
  const marked = markedComment(body);
  const threadRootIds: string[] = [];
  const seenThreads = new Set<string>();
  let hasNonInline = ciActionable;
  for (const comment of fresh) {
    const isInline = comment.kind === "inline" || comment.path !== undefined;
    if (isInline) {
      const rootId = comment.inReplyToId ?? comment.id;
      if (rootId !== undefined && !seenThreads.has(rootId)) {
        seenThreads.add(rootId);
        threadRootIds.push(rootId);
      } else if (rootId === undefined) {
        hasNonInline = true;
      }
    } else {
      hasNonInline = true;
    }
  }

  // Single inline thread with no other feedback: put the full reply right in that thread.
  if (threadRootIds.length === 1 && !hasNonInline && deps.host.replyToReviewComment !== undefined) {
    const [rootId] = threadRootIds as [string];
    try {
      await deps.host.replyToReviewComment(pr.number, rootId, marked);
      return;
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      logger.warn(
        `respond #${pr.number}: could not reply inline to review comment ${rootId}: ${redact(rawMessage, deps.secrets)}`,
      );
      await deps.host.postComment(pr.number, marked);
      return;
    }
  }

  // Multiple inline threads, mixed feedback, or no inline comments: post the full body once top-level.
  await deps.host.postComment(pr.number, marked);

  // Leave a brief marked pointer in each inline thread when supported.
  if (threadRootIds.length > 0 && deps.host.replyToReviewComment !== undefined) {
    const shortMarked = markedComment(inlineShortAck);
    for (const rootId of threadRootIds) {
      try {
        await deps.host.replyToReviewComment(pr.number, rootId, shortMarked);
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        logger.warn(
          `respond #${pr.number}: could not reply inline to review comment ${rootId}: ${redact(rawMessage, deps.secrets)}`,
        );
      }
    }
  }
}

/**
 * Best-effort acknowledgment after a successful revision push when
 * `[respond].ack = true`: add `:rocket:` reactions to handled GitHub comments
 * (conversation and inline) and resolve handled top-level Linear comment threads.
 */
async function acknowledgeHandledComments(
  deps: RespondDeps,
  pr: OpenPr,
  fresh: readonly PrComment[],
  logger: Logger,
): Promise<void> {
  const reacted = new Set<string>();
  const resolved = new Set<string>();

  for (const comment of fresh) {
    if (comment.kind === "tracker") {
      if (
        comment.id !== undefined &&
        comment.parentId === undefined &&
        comment.resolved !== true &&
        deps.source?.resolveComment !== undefined &&
        !resolved.has(comment.id)
      ) {
        resolved.add(comment.id);
        try {
          await deps.source.resolveComment(comment.id);
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          logger.warn(
            `respond #${pr.number}: could not resolve tracker comment ${comment.id}: ${redact(rawMessage, deps.secrets)}`,
          );
        }
      }
      continue;
    }

    if (comment.id === undefined || deps.host.addCommentReaction === undefined) continue;
    const ghKind: "conversation" | "inline" =
      comment.kind === "inline" || comment.path !== undefined ? "inline" : "conversation";
    const key = `${ghKind}:${comment.id}`;
    if (reacted.has(key)) continue;
    reacted.add(key);
    try {
      await deps.host.addCommentReaction(comment.id, ghKind, "rocket");
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      logger.warn(
        `respond #${pr.number}: could not react to ${ghKind} comment ${comment.id}: ${redact(rawMessage, deps.secrets)}`,
      );
    }
  }
}

async function routeRespond(
  deps: RespondDeps,
  config: RespondConfig,
  pr: OpenPr,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
  fresh: readonly PrComment[] = [],
  ciActionable = false,
  preAgentHead?: string,
): Promise<RespondResult> {
  switch (outcome.status) {
    case "blocked": {
      const questions = redact(outcome.questions, deps.secrets);
      await postRespondReply(deps, pr, fresh, ciActionable, questions, logger);
      return { prNumber: pr.number, state: "blocked", summary: questions };
    }

    case "failed": {
      const error = redact(outcome.error, deps.secrets);
      await postRespondReply(
        deps,
        pr,
        fresh,
        ciActionable,
        `The factory hit an error addressing the latest feedback: ${error}`,
        logger,
      );
      return { prNumber: pr.number, state: "failed", summary: error };
    }

    case "noop": {
      const reason =
        outcome.reason === undefined ? undefined : redact(outcome.reason, deps.secrets);
      await postRespondReply(deps, pr, fresh, ciActionable, noopComment(reason), logger);
      return { prNumber: pr.number, state: "noop" };
    }

    case "done": {
      if (
        deps.gate !== undefined &&
        config.gateCommands !== undefined &&
        config.gateCommands.length > 0
      ) {
        const gateResult = await deps.gate.run({
          backend: deps.backend,
          workspace,
          commands: config.gateCommands,
          timeoutMs: config.guardrails.timeoutMs,
          ...(deps.secrets === undefined ? {} : { secrets: deps.secrets }),
        });
        if (!gateResult.passed) {
          const failedSteps = gateResult.steps
            .filter((s) => s.exitCode !== 0)
            .map((s) => `\`${s.name}\` (exit ${s.exitCode})`)
            .join(", ");
          const detail = failedSteps.length > 0 ? `: ${failedSteps}` : "";
          const summary = redact(`gate failed${detail}`, deps.secrets);
          await postRespondReply(
            deps,
            pr,
            fresh,
            ciActionable,
            redact(
              `The factory could not push changes for the latest feedback because the local gate failed${detail}.`,
              deps.secrets,
            ),
            logger,
          );
          logger.warn(`respond #${pr.number}: ${summary}`);
          return { prNumber: pr.number, state: "failed", summary };
        }
      }
      let committed: boolean;
      const pathGuard = buildPathGuard(config, preAgentHead);
      try {
        committed = await commitAndPush(
          deps.backend,
          workspace,
          "respond: address review feedback",
          [],
          pathGuard,
          ["Ghostrail-Pass: respond", "Feedback-Source: human-comment"],
          { signoff: config.signoff === true },
        );
      } catch (error) {
        if (
          error instanceof GitCommitError ||
          error instanceof UnresolvedConflictError ||
          error instanceof PathGuardrailError
        ) {
          const message = redact(error.message, deps.secrets);
          await postRespondReply(
            deps,
            pr,
            fresh,
            ciActionable,
            `The factory hit an error addressing the latest feedback: ${message}`,
            logger,
          );
          logger.warn(`respond #${pr.number}: ${message}`);
          return { prNumber: pr.number, state: "failed", summary: message };
        }
        throw error;
      }
      if (!committed) {
        await postRespondReply(
          deps,
          pr,
          fresh,
          ciActionable,
          "No changes were needed for the latest feedback.",
          logger,
        );
        return { prNumber: pr.number, state: "noop" };
      }
      const summary = redact(outcome.summary, deps.secrets);
      await postRespondReply(
        deps,
        pr,
        fresh,
        ciActionable,
        summary,
        logger,
        "Addressed in the latest update (see PR summary comment).",
      );
      logger.info(`respond #${pr.number}: pushed an update`);
      return { prNumber: pr.number, state: "responded", summary };
    }
  }
}

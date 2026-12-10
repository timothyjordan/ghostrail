import { randomUUID } from "node:crypto";
import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails, ReviewGateConfig } from "../config/schema.js";
import { type RunBudget, createRunBudget } from "../loop/budget.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type {
  Agent,
  AgentOutcome,
  Comment,
  Gate,
  Lock,
  Logger,
  Source,
  WorkItem,
} from "../loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
  type PrReviewFinding,
  type PrStatus,
  gitStageAllArgs,
  hasFailingCheck,
} from "../publish/githost.js";
import { redactSecrets } from "../secrets/redact.js";
import { type EventSink, emitEvent } from "../store/events.js";
import type { CiFixQueueStore } from "./ci-fix-queue.js";
import type { GreenGateStore } from "./green-gate-store.js";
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
import type { RunLookup } from "./run-row.js";
import { isMergeCommand, latestTimestamp, selectNewComments } from "./select.js";
import type { WatermarkStore } from "./store.js";

/** Where the respond pass drops the human feedback for the agent to read. */
export const FEEDBACK_PATH = ".ghostrail/feedback.md";

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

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
  /** Optional per-repo lock preventing concurrent passes from colliding. */
  lock?: Lock;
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
  /** Optional per-PR green-gate state store. */
  greenGateStore?: GreenGateStore;
  /** Optional local gate runner verified before pushing a green-gate auto-fix. */
  gate?: Gate;
  /** Secret values to redact from persisted events and posted PR comments. */
  secrets?: readonly string[];
  /** Clock for green-gate settle-window evaluation; defaults to `new Date().toISOString()`. */
  now?: () => string;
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
  /** Optional `[review]` green-gate configuration. */
  review?: ReviewGateConfig;
  /** Optional `[gate].commands` run before pushing respond or automated green-gate fixes. */
  gateCommands?: readonly string[];
  /** Optional GitHub author associations allowed to trigger respond actions. */
  allowedAssociations?: readonly string[];
  /** Optional author logins explicitly allowed regardless of authorAssociation. */
  allowedAuthors?: readonly string[];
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
  // never re-fetch or re-filter them.
  const withFresh = await mapWithConcurrency(prs, config.guardrails.concurrency, async (pr) => ({
    pr,
    fresh: await freshCommentsFor(deps, config, pr, logger),
    ci: await resolveCiFixRequest(deps, pr, logger),
  }));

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
  const prComments = await deps.host.listComments(pr.number);
  const trackerComments = await listTrackerComments(deps, pr, logger);
  const comments = [...prComments, ...trackerComments];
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
    const result = await routeRespond(deps, config, pr, workspace, outcome, logger);
    const summary = result.summary === undefined ? undefined : redact(result.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && summary !== undefined ? { error: summary } : {}),
      ...(result.state !== "failed" && summary !== undefined ? { summary } : {}),
    });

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

  const reviewerComments: PrReviewFinding[] = prComments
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
    workspace = await deps.backend.provision({
      repoPath: deps.repoPath,
      baseBranch: pr.headBranch,
      branch: pr.headBranch,
      mode: "attach",
      ...(deps.image === undefined ? {} : { image: deps.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });

    const feedback = renderGreenGateFeedback(decision.failingChecks, decision.reviewFindings);
    await writeWorkspaceFile(deps.backend, workspace, FEEDBACK_PATH, feedback);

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
          return {
            prNumber: pr.number,
            state: "failed",
            summary: "green-gate fix failed local gate",
          };
        }
      }

      const committed = await commitAndPush(
        deps.backend,
        workspace,
        "respond: fix CI and automated review findings",
      );
      await deps.greenGateStore?.set(pr.number, {
        fixAttempts: nextAttempts,
        lastPushAt: (deps.now ?? (() => new Date().toISOString()))(),
        notifiedGreen: false,
        notifiedEscalated: false,
      });
      if (!committed) {
        return { prNumber: pr.number, state: "noop" };
      }
      const summary = redact(outcome.summary, deps.secrets);
      logger.info(`respond #${pr.number}: pushed green-gate fix attempt ${nextAttempts}`);
      return { prNumber: pr.number, state: "responded", summary };
    }

    await deps.greenGateStore?.set(pr.number, {
      ...currentState,
      fixAttempts: nextAttempts,
    });
    return routeRespond(deps, config, pr, workspace, outcome, logger);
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
  config: RespondConfig,
  pr: OpenPr,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
): Promise<RespondResult> {
  switch (outcome.status) {
    case "blocked": {
      const questions = redact(outcome.questions, deps.secrets);
      await deps.host.postComment(pr.number, markedComment(questions));
      return { prNumber: pr.number, state: "blocked", summary: questions };
    }

    case "failed": {
      const error = redact(outcome.error, deps.secrets);
      await deps.host.postComment(
        pr.number,
        markedComment(`The factory hit an error addressing the latest feedback: ${error}`),
      );
      return { prNumber: pr.number, state: "failed", summary: error };
    }

    case "noop": {
      const reason =
        outcome.reason === undefined ? undefined : redact(outcome.reason, deps.secrets);
      await deps.host.postComment(pr.number, markedComment(noopComment(reason)));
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
          await deps.host.postComment(
            pr.number,
            markedComment(
              redact(
                `The factory could not push changes for the latest feedback because the local gate failed${detail}.`,
                deps.secrets,
              ),
            ),
          );
          logger.warn(`respond #${pr.number}: ${summary}`);
          return { prNumber: pr.number, state: "failed", summary };
        }
      }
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
      const summary = redact(outcome.summary, deps.secrets);
      await deps.host.postComment(pr.number, markedComment(summary));
      logger.info(`respond #${pr.number}: pushed an update`);
      return { prNumber: pr.number, state: "responded", summary };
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
const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

export async function commitAndPush(
  backend: Backend,
  workspace: Workspace,
  message: string,
): Promise<boolean> {
  for (const args of gitStageAllArgs()) {
    const staged = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, ...args], {
      forwardEnv: false,
    });
    if (staged.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${staged.stderr.trim() || staged.stdout.trim()}`,
      );
    }
  }
  const commit = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, "commit", "-m", message], {
    forwardEnv: false,
  });
  if (commit.exitCode !== 0) return false;
  const push =
    backend.pushBranch !== undefined
      ? await backend.pushBranch(workspace, { branch: workspace.branch })
      : await backend.exec(
          workspace,
          ["git", ...GIT_NO_HOOKS, "-c", "credential.helper=", "push", "origin", workspace.branch],
          { forwardEnv: GIT_NETWORK_ENV },
        );
  if (push.exitCode !== 0) {
    throw new Error(`git push failed: ${push.stderr.trim() || push.stdout.trim()}`);
  }
  return true;
}

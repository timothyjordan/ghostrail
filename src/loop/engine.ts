import { randomUUID } from "node:crypto";
import type { Backend, Workspace } from "../backend/types.js";
import type { GhostrailConfig } from "../config/schema.js";
import { formatGateStepOutput } from "../gate/gate.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import { PathGuardrailError } from "../publish/path-guard.js";
import { redactSecrets } from "../secrets/redact.js";
import {
  type EventSink,
  type RunEvent,
  type RunRow,
  TRIAGE_RUN_KIND,
  emitEvent,
} from "../store/events.js";
import type { RunStore } from "../store/port.js";
import { branchName } from "./branch.js";
import { type RunBudget, createRunBudget } from "./budget.js";
import { writeCommentThread } from "./comments.js";
import { mapWithConcurrency } from "./concurrency.js";
import type {
  Agent,
  AgentOutcome,
  Gate,
  GateResult,
  Lock,
  Logger,
  Publisher,
  PullRequestContent,
  RetryContext,
  Source,
  WorkItem,
} from "./ports.js";
import type { RunResult, TickResult } from "./record.js";
import {
  cycleTag,
  isDue,
  issueText,
  lastScheduledAt,
  nextDueAt,
  parseRecurrence,
  recurrenceComment,
} from "./recurrence.js";
import { buildRetryContext, writeRetryContext } from "./retry-context.js";
import { type RetryDecision, decideRetry, giveUpReason, resolveRetryGuardrails } from "./retry.js";

/** The adapters and services a tick runs against. */
export interface LoopDeps {
  /** Absolute path to the source git repository the factory provisions from. */
  repoPath: string;
  source: Source;
  backend: Backend;
  agent: Agent;
  gate: Gate;
  publisher: Publisher;
  lock: Lock;
  logger?: Logger;
  /** Optional run-event sink (the store). Omit to record nothing. */
  events?: EventSink;
  /**
   * Optional read side of the run store, for the retry-backoff decision at
   * discovery time (`listRuns` is all this needs). Omit to disable
   * backoff/give-up entirely and claim every eligible item, as if it had never
   * failed — the pre-TJ-1573 behavior, kept as the default when there is no
   * history to read.
   */
  history?: Pick<RunStore, "listRuns">;
  /** Optional global store for staging shared artifacts into the workspace. */
  globalStore?: GlobalStore;
  /** Host path to the composed Claude profile, staged into each workspace. */
  claudeProfileDir?: string;
  /** Secret values to redact from persisted or posted output, outcomes, and errors. */
  secrets?: readonly string[];
  /** Optional allowlist of comment authors whose recurrence markers are trusted. */
  trustedRecurrenceAuthors?: readonly string[];
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

/**
 * Say plainly when a tick is running with an uncapped guardrail. "unlimited"
 * never surfaces in a validation error, so the only place it is visible is
 * here, and it has to be, so an uncapped run is never a silent surprise.
 */
function logUncappedGuardrails(logger: Logger, guardrails: GhostrailConfig["guardrails"]): void {
  const uncapped: string[] = [];
  if (guardrails.budgetUsdPerItem === "unlimited") uncapped.push("budget_usd_per_item");
  if (guardrails.maxCostUsdPerRun === "unlimited") uncapped.push("max_cost_usd_per_run");
  if (uncapped.length > 0) {
    logger.warn(`uncapped guardrail(s): ${uncapped.join(", ")}, no spending limit enforced`);
  }
}

/** Emit the gate steps, PR, and outcome captured in a finished item's result. */
async function recordResult(
  sink: EventSink | undefined,
  runId: string,
  result: RunResult,
  secrets?: readonly string[],
): Promise<void> {
  if (sink === undefined) return;
  const ts = Date.now();
  for (const step of result.gate?.steps ?? []) {
    const stdout = step.stdout === undefined ? undefined : redact(step.stdout, secrets);
    const stderr = step.stderr === undefined ? undefined : redact(step.stderr, secrets);
    await emitEvent(sink, {
      type: "gate_step",
      runId,
      ts,
      name: step.name,
      exitCode: step.exitCode,
      durationMs: step.durationMs,
      ...(stdout === undefined ? {} : { stdout }),
      ...(stderr === undefined ? {} : { stderr }),
    });
  }
  if (result.prUrl !== undefined) {
    const match = result.prUrl.match(/\/pull\/(\d+)/);
    await emitEvent(sink, {
      type: "pr_opened",
      runId,
      ts,
      prNumber: match ? Number(match[1]) : 0,
      prUrl: result.prUrl,
    });
  }
  const error = result.error === undefined ? undefined : redact(result.error, secrets);
  const summary = result.summary === undefined ? undefined : redact(result.summary, secrets);
  await emitEvent(sink, {
    type: "outcome",
    runId,
    ts,
    state: result.state,
    ...(error === undefined ? {} : { error }),
    ...(summary === undefined ? {} : { summary }),
    ...(result.failureKind === undefined ? {} : { failureKind: result.failureKind }),
  });
}

/** The eligible items that are due to run, and the branch tag for each one's cycle. */
interface DueItems {
  items: WorkItem[];
  /**
   * Branch tag per item id, carried only for a recurring item that has already
   * completed a cycle. A non-recurring item, and a recurring item's first
   * cycle, are absent here and so keep the branch name they have always had.
   */
  cycleTags: Map<string, string>;
}

/**
 * Drop eligible items that carry a recurrence tag (`#weekly`, `#every-3d`, ...)
 * but already ran within their interval. An item with no recurrence tag always
 * passes through unchanged, and pays no `listComments` call: only tagged items
 * need one to find their last "next eligible" marker.
 *
 * The marker that made a recurring item due also names its cycle, so the same
 * read yields the branch tag that keeps this cycle off the previous cycle's
 * branch (TJ-1689).
 */
async function filterDue(
  source: Source,
  items: WorkItem[],
  trustedAuthors?: ReadonlySet<string>,
): Promise<DueItems> {
  const now = new Date();
  const checked = await Promise.all(
    items.map(async (item) => {
      const recurrence = parseRecurrence(issueText(item));
      if (recurrence === undefined) return { item, due: true, scheduledAt: undefined };
      const scheduledAt = lastScheduledAt(await source.listComments(item), trustedAuthors);
      return { item, due: isDue(scheduledAt, now), scheduledAt };
    }),
  );

  const cycleTags = new Map<string, string>();
  for (const row of checked) {
    if (row.due && row.scheduledAt !== undefined) {
      cycleTags.set(row.item.id, cycleTag(row.scheduledAt));
    }
  }
  return { items: checked.filter((row) => row.due).map((row) => row.item), cycleTags };
}

/**
 * After a recurring item's `done` outcome, release it back to the eligible
 * pool (the same `reset` call a failure uses) with a comment recording when it
 * is next due, so `filterDue` skips it until that interval has elapsed. A
 * non-recurring item is untouched: it stays claimed, exactly as before.
 */
async function rescheduleIfRecurring(
  deps: LoopDeps,
  item: WorkItem,
  logger: Logger,
): Promise<void> {
  const recurrence = parseRecurrence(issueText(item));
  if (recurrence === undefined) return;
  const scheduledAt = nextDueAt(recurrence, new Date());
  await deps.source.comment(item, recurrenceComment(recurrence, scheduledAt));
  await deps.source.reset(item);
  logger.info(
    `${item.id}: recurring (${recurrence.label}), next eligible ${scheduledAt.toISOString()}`,
  );
}

/** Fix-loop run rows keyed by item id, excluding triage rows so the two loops never interfere. */
function groupByItem(rows: readonly RunRow[]): Map<string, RunRow[]> {
  const byItem = new Map<string, RunRow[]>();
  for (const row of rows) {
    if (row.itemId === undefined || row.kind === TRIAGE_RUN_KIND) continue;
    const existing = byItem.get(row.itemId);
    if (existing === undefined) byItem.set(row.itemId, [row]);
    else existing.push(row);
  }
  return byItem;
}

/** Swallow errors from a best-effort cleanup call so it can't mask the real outcome. */
async function ignoreErrors(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // best-effort; nothing to do
  }
}

/**
 * Run one factory tick: discover eligible work, and for each item (up to the
 * `max_items_per_run` guardrail) claim it, provision an isolated workspace, run
 * the agent, gate a successful change, and route the outcome to a PR (done),
 * back to a human (blocked/noop), or to a reset (failed). The whole tick runs
 * under a single global lock so only one tick executes at a time; if the lock
 * is already held, nothing runs.
 *
 * The loop owns no tracker, git, or agent specifics: every side effect goes
 * through the injected ports, and the agent and gate run their commands through
 * the backend. Auto-merge is never performed here; a green run ends at an open
 * pull request.
 */
export async function runTick(deps: LoopDeps, config: GhostrailConfig): Promise<TickResult> {
  const logger = deps.logger ?? nullLogger;

  const acquired = await deps.lock.acquire();
  if (!acquired) {
    logger.warn("another tick holds the lock; skipping");
    return { lockAcquired: false, results: [] };
  }

  let results: RunResult[] = [];
  try {
    const eligible = await deps.source.listEligible();
    const hasRecurring = eligible.some((item) => parseRecurrence(issueText(item)) !== undefined);
    const resolvedAuthors: string[] = [];
    if (deps.trustedRecurrenceAuthors !== undefined) {
      for (const author of deps.trustedRecurrenceAuthors) {
        const trimmed = author.trim();
        if (trimmed.length > 0) resolvedAuthors.push(trimmed.toLowerCase());
      }
    }
    if (hasRecurring && deps.source.getTrustedAuthors !== undefined) {
      for (const author of await deps.source.getTrustedAuthors()) {
        const trimmed = author.trim();
        if (trimmed.length > 0) resolvedAuthors.push(trimmed.toLowerCase());
      }
    }
    const trustedRecurrenceAuthors =
      resolvedAuthors.length > 0 ? new Set(resolvedAuthors) : undefined;
    const { items: due, cycleTags } = await filterDue(
      deps.source,
      eligible,
      trustedRecurrenceAuthors,
    );
    if (due.length < eligible.length) {
      logger.info(`${eligible.length - due.length} recurring item(s) not yet due, skipping`);
    }

    // Backoff and give-up are read from the run history the store already
    // keeps, at discovery time, so a failing item costs nothing extra to
    // track. No history reader means no memory of past failures: every
    // due item is claimed, exactly as before this guardrail existed.
    const retryGuardrails = resolveRetryGuardrails(config.guardrails);
    const rowsByItem =
      deps.history === undefined ? undefined : groupByItem(await deps.history.listRuns());
    const now = Date.now();
    const ready: WorkItem[] = [];
    const retryContexts = new Map<string, RetryContext>();
    const givingUp: { item: WorkItem; decision: RetryDecision }[] = [];
    let waiting = 0;
    for (const item of due) {
      if (rowsByItem === undefined) {
        ready.push(item);
        continue;
      }
      const itemRows = rowsByItem.get(item.id) ?? [];
      const decision = decideRetry(itemRows, now, retryGuardrails);
      if (decision.action === "ready") {
        ready.push(item);
        const retryContext = buildRetryContext(itemRows);
        if (retryContext !== undefined) retryContexts.set(item.id, retryContext);
      } else if (decision.action === "waiting") waiting++;
      else givingUp.push({ item, decision });
    }

    const items = ready.slice(0, config.guardrails.maxItemsPerRun);
    const { concurrency } = config.guardrails;
    const waitingNote = waiting > 0 ? `, ${waiting} waiting on backoff` : "";
    const givingUpNote = givingUp.length > 0 ? `, giving up on ${givingUp.length}` : "";
    logger.info(
      `discovered ${eligible.length} eligible item(s), taking ${items.length} (concurrency ${concurrency})${waitingNote}${givingUpNote}`,
    );
    logUncappedGuardrails(logger, config.guardrails);

    // Give-ups run first and unconditionally: unlike a real attempt, this is
    // one cheap tracker mutation with no agent, so it does not compete with
    // max_items_per_run or the cost budget.
    const givenUp: RunResult[] = [];
    for (const { item, decision } of givingUp) {
      givenUp.push(await giveUp(deps, item, decision, retryGuardrails, logger));
    }

    // One budget for the whole tick, shared by every worker. Safe to share
    // because JS runs them on one thread: a charge cannot interleave with a
    // check. See createRunBudget for why an unmeasured run is not free.
    const budget = createRunBudget(
      config.guardrails.maxCostUsdPerRun,
      config.guardrails.budgetUsdPerItem,
    );

    // runItem never throws (it catches and returns a failed result), so the
    // bounded map cannot reject and every item is accounted for, in order.
    results = [
      ...givenUp,
      ...(await mapWithConcurrency(items, concurrency, (item) =>
        runItem(
          deps,
          config,
          item,
          logger,
          budget,
          cycleTags.get(item.id),
          retryContexts.get(item.id),
        ),
      )),
    ];

    if (budget.unmeasured() > 0) {
      logger.warn(
        `${budget.unmeasured()} run(s) reported no cost and were charged the per-item budget; the $${budget.spentUsd().toFixed(2)} total is an upper bound, not a measurement`,
      );
    }
  } finally {
    await deps.lock.release();
  }

  return { lockAcquired: true, results };
}

/**
 * Give up on an item whose failure allowance (persistent or transient) is
 * exhausted: claim it just enough to say why on the tracker, then hand it to a
 * human exactly like a `blocked` outcome — no agent run, no gate, no cost.
 * Recorded to the run store as its own run (state "abandoned") so it shows up
 * on the board like any other run, distinct from the failed runs before it.
 */
async function giveUp(
  deps: LoopDeps,
  item: WorkItem,
  decision: RetryDecision,
  retryGuardrails: ReturnType<typeof resolveRetryGuardrails>,
  logger: Logger,
): Promise<RunResult> {
  const runId = randomUUID();
  const reason = giveUpReason(decision, retryGuardrails);
  let claimed = false;
  try {
    const didClaim = await deps.source.claim(item);
    if (!didClaim) {
      logger.info(`${item.id}: claim lost while giving up, skipping`);
      return { itemId: item.id, state: "skipped" };
    }
    await emitEvent(deps.events, {
      type: "claimed",
      runId,
      ts: Date.now(),
      itemId: item.id,
      title: item.title,
      // A give-up row links to its tracker item like any other row (TJ-1653);
      // it is the row a human is most likely to want to open.
      ...(item.url === undefined ? {} : { url: item.url }),
    });
    claimed = true;
    logger.info(`${item.id}: ${reason}`);
    await deps.source.comment(item, reason);
    await deps.source.reassignToHuman(item);
    const result: RunResult = { itemId: item.id, state: "abandoned", summary: reason };
    await recordResult(deps.events, runId, result, deps.secrets);
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    if (claimed) {
      logger.warn(`${item.id}: errored while giving up, resetting: ${message}`);
      await ignoreErrors(() => deps.source.reset(item));
      await emitEvent(deps.events, {
        type: "outcome",
        runId,
        ts: Date.now(),
        state: "failed",
        error: message,
        failureKind: "transient",
      });
    } else {
      logger.warn(`${item.id}: errored while claiming to give up: ${message}`);
    }
    return { itemId: item.id, state: "failed", error: message, failureKind: "transient" };
  }
}

async function runItem(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  logger: Logger,
  budget: RunBudget,
  /** The branch tag for a recurring item's current cycle; absent for every other item. */
  cycle?: string,
  /** Prior-attempt failure context for retries; absent on the first attempt. */
  retryContext?: RetryContext,
): Promise<RunResult> {
  let workspace: Workspace | undefined;
  const runId = randomUUID();
  try {
    // Before the claim, deliberately. An item left in Todo needs no rollback,
    // where one claimed and then abandoned has to be reset, and a reset that
    // fails leaves the item assigned to a bot that is not working it. The cost
    // of checking here is that the cap bounds what is STARTED, not what is
    // finished: with concurrency N, N items can already be in flight.
    if (budget.exhausted()) {
      logger.info(
        `${item.id}: run budget of $${config.guardrails.maxCostUsdPerRun} reached ($${budget.spentUsd().toFixed(2)} spent), leaving it for the next tick`,
      );
      return { itemId: item.id, state: "skipped" };
    }

    const claimed = await deps.source.claim(item);
    if (!claimed) {
      logger.info(`${item.id}: claim lost, skipping`);
      return { itemId: item.id, state: "skipped" };
    }
    await emitEvent(deps.events, {
      type: "claimed",
      runId,
      ts: Date.now(),
      itemId: item.id,
      title: item.title,
      ...(item.url === undefined ? {} : { url: item.url }),
    });

    const source = config.factory.source;
    workspace = await deps.backend.provision({
      repoPath: source ?? deps.repoPath,
      baseBranch: config.factory.baseBranch,
      branch: branchName(config.output.branchPrefix, item.id, item.title, cycle),
      ...(source === undefined ? {} : { clone: true }),
      ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });
    await emitEvent(deps.events, {
      type: "provisioned",
      runId,
      ts: Date.now(),
      backend: workspace.backend,
      branch: workspace.branch,
    });

    if (deps.globalStore !== undefined && config.artifacts.length > 0) {
      await stageArtifacts(deps.backend, workspace, deps.globalStore, config.artifacts, logger);
    }

    await writeCommentThread(deps.source, deps.backend, workspace, item, logger);
    await writeRetryContext(deps.backend, workspace, retryContext, deps.secrets);

    const preAgentHead = await capturePreAgentHead(deps.backend, workspace, config);

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
      ...(retryContext === undefined ? {} : { retryContext }),
    });
    budget.charge(outcome.costUsd);
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    const result = await route(deps, config, item, workspace, outcome, logger, preAgentHead);
    await recordResult(deps.events, runId, result, deps.secrets);
    if (result.state === "done") {
      try {
        await rescheduleIfRecurring(deps, item, logger);
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        const message = redact(rawMessage, deps.secrets);
        logger.warn(`${item.id}: failed to reschedule recurring item: ${message}`);
      }
    }
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`${item.id}: errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    // Everything that lands here happened outside the agent's own work
    // (provisioning, staging, an unexpected port throw), so it counts against
    // the transient allowance rather than the one a wrong change would.
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "failed",
      error: message,
      failureKind: "transient",
    });
    return { itemId: item.id, state: "failed", error: message, failureKind: "transient" };
  } finally {
    if (workspace !== undefined) {
      await ignoreErrors(() => deps.backend.teardown(workspace as Workspace));
    }
  }
}

/**
 * The tracker comment for a run that changed nothing. A noop leaves the item
 * open, so the comment has to carry enough for the person receiving it to
 * decide whether to close it, re-scope it, or send it back.
 */
function noopComment(reason: string | undefined): string {
  const opening = "The factory ran this item and made no change.";
  return reason === undefined
    ? `${opening} The agent gave no reason, so this one needs a human look.`
    : `${opening}\n\n${reason}`;
}

/**
 * Capture the provisioned workspace HEAD commit SHA before the agent runs, so
 * path-guardrail checks stay anchored to an immutable commit even if the agent
 * deletes or moves branch/remote refs inside the workspace.
 */
async function capturePreAgentHead(
  backend: Backend,
  workspace: Workspace,
  config: GhostrailConfig,
): Promise<string | undefined> {
  const hasPathGuard =
    (config.output.allowedPaths !== undefined && config.output.allowedPaths.length > 0) ||
    (config.output.forbiddenPaths !== undefined && config.output.forbiddenPaths.length > 0);
  if (!hasPathGuard) return undefined;
  const head = await backend.exec(
    workspace,
    ["git", "-c", "core.hooksPath=/dev/null", "rev-parse", "--verify", "HEAD"],
    { forwardEnv: false },
  );
  const sha = head.stdout.trim();
  return head.exitCode === 0 && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}

async function route(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
  preAgentHead?: string,
): Promise<RunResult> {
  switch (outcome.status) {
    case "noop": {
      const reason =
        outcome.reason === undefined ? undefined : redact(outcome.reason, deps.secrets);
      logger.info(
        reason === undefined ? `${item.id}: no change` : `${item.id}: no change, ${reason}`,
      );
      // A noop is not a failure, so it does not reset: putting the item back in
      // the eligible pool would have the next tick claim it, run the agent, and
      // noop again, forever, at full agent cost per tick. It is not success
      // either, so it must not stay claimed by the bot, which is what silently
      // stranded items In Progress with nothing on the tracker to explain it.
      // Say what happened and give it to a person, exactly like "blocked".
      await deps.source.comment(item, noopComment(reason));
      await deps.source.reassignToHuman(item);
      return {
        itemId: item.id,
        state: "noop",
        ...(reason === undefined ? {} : { summary: reason }),
      };
    }

    case "blocked": {
      const questions = redact(outcome.questions, deps.secrets);
      logger.info(`${item.id}: blocked, handing back to a human`);
      await deps.source.comment(item, questions);
      // Hand back to the last human and leave it there. We do NOT reset/unassign:
      // that would either re-queue it or drop the assignment, and the point of
      // "blocked" is that a specific person now owns the open question.
      await deps.source.reassignToHuman(item);
      return { itemId: item.id, state: "blocked", summary: questions };
    }

    case "failed": {
      const failureKind = outcome.transient === true ? "transient" : "persistent";
      const error = redact(outcome.error, deps.secrets);
      logger.info(`${item.id}: agent failed, resetting`);
      await deps.source.comment(item, error);
      await deps.source.reset(item);
      return { itemId: item.id, state: "failed", error, failureKind };
    }

    case "done":
      return routeDone(
        deps,
        config,
        item,
        workspace,
        outcome.summary,
        prContent(outcome, preAgentHead),
        logger,
      );
  }
}

/** The optional PR parts of a done outcome, dropping the fields the agent omitted. */
function prContent(
  outcome: Extract<AgentOutcome, { status: "done" }>,
  baseRef?: string,
): PullRequestContent {
  return {
    ...(outcome.type === undefined ? {} : { commitType: outcome.type }),
    ...(outcome.testPlan === undefined ? {} : { testPlan: outcome.testPlan }),
    ...(baseRef === undefined ? {} : { baseRef }),
  };
}

async function routeDone(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  workspace: Workspace,
  rawSummary: string,
  rawContent: PullRequestContent,
  logger: Logger,
): Promise<RunResult> {
  const summary = redact(rawSummary, deps.secrets);
  const content: PullRequestContent = {
    ...(rawContent.commitType === undefined ? {} : { commitType: rawContent.commitType }),
    ...(rawContent.testPlan === undefined
      ? {}
      : { testPlan: redact(rawContent.testPlan, deps.secrets) }),
    ...(rawContent.baseRef === undefined ? {} : { baseRef: rawContent.baseRef }),
  };
  if (config.gate.commands.length > 0) {
    const gate = await deps.gate.run({
      backend: deps.backend,
      workspace,
      commands: config.gate.commands,
      timeoutMs: config.guardrails.timeoutMs,
      ...(deps.secrets === undefined ? {} : { secrets: deps.secrets }),
    });
    if (!gate.passed) {
      const failed = gate.steps.find((step) => step.exitCode !== 0);
      const reason = redact(
        failed ? `gate failed at step "${failed.name}"` : "gate failed",
        deps.secrets,
      );
      const rawOutput = failed === undefined ? undefined : formatGateStepOutput(failed);
      const output = rawOutput === undefined ? undefined : redact(rawOutput, deps.secrets);
      const comment = output === undefined ? reason : `${reason}\n\n\`\`\`\n${output}\n\`\`\``;
      logger.info(`${item.id}: ${reason}, resetting`);
      await deps.source.comment(item, comment);
      await deps.source.reset(item);
      // A red gate means the agent's own change was wrong, not that anything
      // around it misbehaved: it counts against the persistent allowance.
      return { itemId: item.id, state: "failed", error: reason, gate, failureKind: "persistent" };
    }

    if (!config.output.openPr) {
      return { itemId: item.id, state: "done", summary, gate };
    }
    return publishWithPathGuardHandling(deps, item, workspace, summary, content, logger, gate);
  }

  if (!config.output.openPr) {
    return { itemId: item.id, state: "done", summary };
  }
  return publishWithPathGuardHandling(deps, item, workspace, summary, content, logger);
}

async function publishWithPathGuardHandling(
  deps: LoopDeps,
  item: WorkItem,
  workspace: Workspace,
  summary: string,
  content: PullRequestContent,
  logger: Logger,
  gate?: GateResult,
): Promise<RunResult> {
  try {
    const pr = await deps.publisher.openPullRequest(item, workspace, summary, content);
    logger.info(`${item.id}: opened ${pr.url}`);
    return {
      itemId: item.id,
      state: "done",
      summary,
      ...(gate === undefined ? {} : { gate }),
      prUrl: pr.url,
    };
  } catch (error) {
    if (error instanceof PathGuardrailError) {
      const reason = redact(error.message, deps.secrets);
      logger.info(`${item.id}: ${reason}, resetting`);
      await deps.source.comment(item, reason);
      await deps.source.reset(item);
      return {
        itemId: item.id,
        state: "failed",
        error: reason,
        ...(gate === undefined ? {} : { gate }),
        failureKind: "persistent",
      };
    }
    throw error;
  }
}

import { randomUUID } from "node:crypto";
import type { Backend, Workspace } from "../backend/types.js";
import type { GhostrailConfig } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import type { EventSink, RunEvent } from "../store/events.js";
import { branchName } from "./branch.js";
import { type RunBudget, createRunBudget } from "./budget.js";
import { mapWithConcurrency } from "./concurrency.js";
import type {
  Agent,
  AgentOutcome,
  Gate,
  Lock,
  Logger,
  Publisher,
  PullRequestContent,
  Source,
  WorkItem,
} from "./ports.js";
import type { RunResult, TickResult } from "./record.js";
import {
  isDue,
  issueText,
  lastScheduledAt,
  nextDueAt,
  parseRecurrence,
  recurrenceComment,
} from "./recurrence.js";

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
  /** Optional global store for staging shared artifacts into the workspace. */
  globalStore?: GlobalStore;
  /** Host path to the composed Claude profile, staged into each workspace. */
  claudeProfileDir?: string;
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

/** Emit an event to the sink if present; recording never breaks a run. */
async function emitEvent(sink: EventSink | undefined, event: RunEvent): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.emit(event);
  } catch {
    // recording is best-effort
  }
}

/** Emit the gate steps, PR, and outcome captured in a finished item's result. */
async function recordResult(
  sink: EventSink | undefined,
  runId: string,
  result: RunResult,
): Promise<void> {
  if (sink === undefined) return;
  const ts = Date.now();
  for (const step of result.gate?.steps ?? []) {
    await emitEvent(sink, { type: "gate_step", runId, ts, ...step });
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
  await emitEvent(sink, {
    type: "outcome",
    runId,
    ts,
    state: result.state,
    ...(result.error === undefined ? {} : { error: result.error }),
    ...(result.summary === undefined ? {} : { summary: result.summary }),
  });
}

/**
 * Drop eligible items that carry a recurrence tag (`#weekly`, `#every-3d`, ...)
 * but already ran within their interval. An item with no recurrence tag always
 * passes through unchanged, and pays no `listComments` call: only tagged items
 * need one to find their last "next eligible" marker.
 */
async function filterDue(source: Source, items: WorkItem[]): Promise<WorkItem[]> {
  const now = new Date();
  const due = await Promise.all(
    items.map(async (item) => {
      const recurrence = parseRecurrence(issueText(item));
      if (recurrence === undefined) return true;
      const comments = await source.listComments(item);
      return isDue(lastScheduledAt(comments), now);
    }),
  );
  return items.filter((_, index) => due[index]);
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
    const due = await filterDue(deps.source, eligible);
    if (due.length < eligible.length) {
      logger.info(`${eligible.length - due.length} recurring item(s) not yet due, skipping`);
    }
    const items = due.slice(0, config.guardrails.maxItemsPerRun);
    const { concurrency } = config.guardrails;
    logger.info(
      `discovered ${eligible.length} eligible item(s), taking ${items.length} (concurrency ${concurrency})`,
    );

    // One budget for the whole tick, shared by every worker. Safe to share
    // because JS runs them on one thread: a charge cannot interleave with a
    // check. See createRunBudget for why an unmeasured run is not free.
    const budget = createRunBudget(
      config.guardrails.maxCostUsdPerRun,
      config.guardrails.budgetUsdPerItem,
    );

    // runItem never throws (it catches and returns a failed result), so the
    // bounded map cannot reject and every item is accounted for, in order.
    results = await mapWithConcurrency(items, concurrency, (item) =>
      runItem(deps, config, item, logger, budget),
    );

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

async function runItem(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  logger: Logger,
  budget: RunBudget,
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
    });

    const source = config.factory.source;
    workspace = await deps.backend.provision({
      repoPath: source ?? deps.repoPath,
      baseBranch: config.factory.baseBranch,
      branch: branchName(config.output.branchPrefix, item.id, item.title),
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

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
    });
    budget.charge(outcome.costUsd);
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    const result = await route(deps, config, item, workspace, outcome, logger);
    if (result.state === "done") {
      await rescheduleIfRecurring(deps, item, logger);
    }
    await recordResult(deps.events, runId, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`${item.id}: errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "failed",
      error: message,
    });
    return { itemId: item.id, state: "failed", error: message };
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

async function route(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
): Promise<RunResult> {
  switch (outcome.status) {
    case "noop": {
      const { reason } = outcome;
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

    case "blocked":
      logger.info(`${item.id}: blocked, handing back to a human`);
      await deps.source.comment(item, outcome.questions);
      // Hand back to the last human and leave it there. We do NOT reset/unassign:
      // that would either re-queue it or drop the assignment, and the point of
      // "blocked" is that a specific person now owns the open question.
      await deps.source.reassignToHuman(item);
      return { itemId: item.id, state: "blocked", summary: outcome.questions };

    case "failed":
      logger.info(`${item.id}: agent failed, resetting`);
      await deps.source.comment(item, outcome.error);
      await deps.source.reset(item);
      return { itemId: item.id, state: "failed", error: outcome.error };

    case "done":
      return routeDone(deps, config, item, workspace, outcome.summary, prContent(outcome), logger);
  }
}

/** The optional PR parts of a done outcome, dropping the fields the agent omitted. */
function prContent(outcome: Extract<AgentOutcome, { status: "done" }>): PullRequestContent {
  return {
    ...(outcome.type === undefined ? {} : { commitType: outcome.type }),
    ...(outcome.testPlan === undefined ? {} : { testPlan: outcome.testPlan }),
  };
}

async function routeDone(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  workspace: Workspace,
  summary: string,
  content: PullRequestContent,
  logger: Logger,
): Promise<RunResult> {
  if (config.gate.commands.length > 0) {
    const gate = await deps.gate.run({
      backend: deps.backend,
      workspace,
      commands: config.gate.commands,
      timeoutMs: config.guardrails.timeoutMs,
    });
    if (!gate.passed) {
      const failed = gate.steps.find((step) => step.exitCode !== 0);
      const reason = failed ? `gate failed at step "${failed.name}"` : "gate failed";
      logger.info(`${item.id}: ${reason}, resetting`);
      await deps.source.comment(item, reason);
      await deps.source.reset(item);
      return { itemId: item.id, state: "failed", error: reason, gate };
    }

    if (!config.output.openPr) {
      return { itemId: item.id, state: "done", summary, gate };
    }
    const pr = await deps.publisher.openPullRequest(item, workspace, summary, content);
    logger.info(`${item.id}: opened ${pr.url}`);
    return { itemId: item.id, state: "done", summary, gate, prUrl: pr.url };
  }

  if (!config.output.openPr) {
    return { itemId: item.id, state: "done", summary };
  }
  const pr = await deps.publisher.openPullRequest(item, workspace, summary, content);
  logger.info(`${item.id}: opened ${pr.url}`);
  return { itemId: item.id, state: "done", summary, prUrl: pr.url };
}

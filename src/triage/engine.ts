import { randomUUID } from "node:crypto";
import { readWorkspaceFile } from "../agent/runner.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, GhostrailConfig } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import { branchName } from "../loop/branch.js";
import { type RunBudget, createRunBudget } from "../loop/budget.js";
import { writeCommentThread } from "../loop/comments.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type { Agent, AgentOutcome, Lock, Logger, TriageSource, WorkItem } from "../loop/ports.js";
import {
  type RetryDecision,
  decideRetry,
  giveUpReason,
  resolveRetryGuardrails,
} from "../loop/retry.js";
import { redactSecrets } from "../secrets/redact.js";
import {
  type EventSink,
  type FailureKind,
  type RunEvent,
  type RunRow,
  TRIAGE_RUN_KIND,
} from "../store/events.js";
import type { RunStore } from "../store/port.js";
import { type TriageResult, applyTriagePlan } from "./apply.js";
import { parseTriagePlan } from "./plan.js";

/** Path, relative to the workspace root, where the triage agent writes its plan. */
export const TRIAGE_PLAN_PATH = ".ghostrail/triage.json";

const BRANCH_PREFIX = "triage";
const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

/** The result of a triage tick (one per item). */
export interface TriageTickResult {
  lockAcquired: boolean;
  results: TriageResult[];
}

export interface TriageDeps {
  repoPath: string;
  source: TriageSource;
  backend: Backend;
  agent: Agent;
  lock: Lock;
  logger?: Logger;
  /** Optional global store for staging shared artifacts into the workspace. */
  globalStore?: GlobalStore;
  /** Host path to the composed Claude profile, staged into each workspace. */
  claudeProfileDir?: string;
  /**
   * Where run events go, so a triage pass shows up on the board and the
   * dashboard like a fix-loop run does. Absent means "don't record".
   */
  events?: EventSink;
  /**
   * Optional read side of the run store, for the retry-backoff decision at
   * discovery time (`listRuns` is all this needs). Omit to disable
   * backoff/give-up and claim every eligible triage item.
   */
  history?: Pick<RunStore, "listRuns">;
  /** Secret values to redact from persisted events and posted tracker comments. */
  secrets?: readonly string[];
}

/** Emit an event to the sink if present; recording never breaks a pass. */
async function emitEvent(sink: EventSink | undefined, event: RunEvent): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.emit(event);
  } catch {
    // recording is best-effort
  }
}

/** Emit the one `outcome` event that closes out a triage item's row. */
async function recordOutcome(
  sink: EventSink | undefined,
  runId: string,
  result: TriageResult,
  secrets?: readonly string[],
  failureKind?: FailureKind,
): Promise<void> {
  const rawSummary = triageSummary(result);
  const summary = rawSummary === undefined ? undefined : redact(rawSummary, secrets);
  const error = result.error === undefined ? undefined : redact(result.error, secrets);
  await emitEvent(sink, {
    type: "outcome",
    runId,
    ts: Date.now(),
    state: result.state,
    ...(error === undefined ? {} : { error }),
    ...(summary === undefined ? {} : { summary }),
    ...(failureKind === undefined ? {} : { failureKind }),
  });
}

/**
 * The `kind` a triage row carries, so the board can tell which pass produced
 * it. The fix loop sets no kind, so an absent one keeps meaning "fix loop"
 * and no row already in a store changes meaning.
 *
 * Defined in `src/store/events.ts`, next to the rest of `RunRow`'s
 * vocabulary, and re-exported here so nothing importing it from this module
 * changes.
 */
export { TRIAGE_RUN_KIND };

/** What a finished triage item is worth saying on its row, or undefined for noop. */
export function triageSummary(result: TriageResult): string | undefined {
  if (result.state !== "split") return undefined;
  const created = result.createdIds ?? [];
  const count = `${created.length} sub-issue${created.length === 1 ? "" : "s"}`;
  return created.length === 0
    ? `Split into ${count}.`
    : `Split into ${count}: ${created.join(", ")}.`;
}

/** Group triage-only run rows by item id so fix-loop and triage streaks never interfere. */
function groupTriageRowsByItem(rows: readonly RunRow[]): Map<string, RunRow[]> {
  const byItem = new Map<string, RunRow[]>();
  for (const row of rows) {
    if (row.kind !== TRIAGE_RUN_KIND || row.itemId === undefined) continue;
    const existing = byItem.get(row.itemId);
    if (existing === undefined) byItem.set(row.itemId, [row]);
    else existing.push(row);
  }
  return byItem;
}

async function ignoreErrors(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // best-effort
  }
}

/**
 * Run one triage tick: discover issues in the triage queue and, for each (up to
 * the guardrails), claim it, provision a workspace for repo context, run the
 * triage agent (which writes a decomposition plan), and apply that plan through
 * the source. Like the run loop it holds a single global lock and never touches
 * code or PRs. Requires `config.triage` to be set.
 */
export async function triageTick(
  deps: TriageDeps,
  config: GhostrailConfig,
): Promise<TriageTickResult> {
  const logger = deps.logger ?? nullLogger;
  if (config.triage === undefined) {
    throw new Error("triage requires a [triage] config section");
  }
  const triage = config.triage;

  const acquired = await deps.lock.acquire();
  if (!acquired) {
    logger.warn("another tick holds the lock; skipping");
    return { lockAcquired: false, results: [] };
  }

  try {
    const eligible = await deps.source.listEligible();
    const retryGuardrails = resolveRetryGuardrails(config.guardrails);
    const rowsByItem =
      deps.history === undefined ? undefined : groupTriageRowsByItem(await deps.history.listRuns());
    const now = Date.now();
    const ready: WorkItem[] = [];
    const givingUp: { item: WorkItem; decision: RetryDecision }[] = [];
    let waiting = 0;
    for (const item of eligible) {
      if (rowsByItem === undefined) {
        ready.push(item);
        continue;
      }
      const itemRows = rowsByItem.get(item.id) ?? [];
      const decision = decideRetry(itemRows, now, retryGuardrails);
      if (decision.action === "ready") ready.push(item);
      else if (decision.action === "waiting") waiting++;
      else givingUp.push({ item, decision });
    }

    const items = ready.slice(0, config.guardrails.maxItemsPerRun);
    const waitingNote = waiting > 0 ? `, ${waiting} waiting on backoff` : "";
    const givingUpNote = givingUp.length > 0 ? `, giving up on ${givingUp.length}` : "";
    logger.info(
      `triage: discovered ${eligible.length} item(s), taking ${items.length}${waitingNote}${givingUpNote}`,
    );

    const givenUp: TriageResult[] = [];
    for (const { item, decision } of givingUp) {
      givenUp.push(await giveUp(deps, item, decision, retryGuardrails, logger));
    }

    const budget = createRunBudget(
      config.guardrails.maxCostUsdPerRun,
      config.guardrails.budgetUsdPerItem,
    );
    const results = [
      ...givenUp,
      ...(await mapWithConcurrency(items, config.guardrails.concurrency, (item) => {
        if (budget.exhausted()) {
          logger.info(`${item.id}: tick budget exhausted, skipping`);
          return Promise.resolve<TriageResult>({ itemId: item.id, state: "noop" });
        }
        return triageItem(deps, config, triage.prompt, item, logger, budget);
      })),
    ];
    return { lockAcquired: true, results };
  } finally {
    await deps.lock.release();
  }
}

/**
 * Give up on a triage item whose failure allowance is exhausted: claim it,
 * comment why, hand it to a human, and record an "abandoned" triage row.
 */
async function giveUp(
  deps: TriageDeps,
  item: WorkItem,
  decision: RetryDecision,
  retryGuardrails: ReturnType<typeof resolveRetryGuardrails>,
  logger: Logger,
): Promise<TriageResult> {
  const runId = randomUUID();
  const reason = giveUpReason(decision, retryGuardrails);
  let claimed = false;
  try {
    const didClaim = await deps.source.claim(item);
    if (!didClaim) {
      logger.info(`${item.id}: claim lost while giving up, skipping`);
      return { itemId: item.id, state: "noop" };
    }
    await emitEvent(deps.events, {
      type: "claimed",
      runId,
      ts: Date.now(),
      itemId: item.id,
      title: item.title,
      kind: TRIAGE_RUN_KIND,
      ...(item.url === undefined ? {} : { url: item.url }),
    });
    claimed = true;
    logger.info(`${item.id}: ${reason}`);
    await deps.source.comment(item, reason);
    await deps.source.reassignToHuman(item);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "abandoned",
      summary: redact(reason, deps.secrets),
    });
    return { itemId: item.id, state: "noop" };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    if (claimed) {
      logger.warn(`${item.id}: triage errored while giving up, resetting: ${message}`);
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
      logger.warn(`${item.id}: triage errored while claiming to give up: ${message}`);
    }
    return { itemId: item.id, state: "failed", error: message };
  }
}

async function triageItem(
  deps: TriageDeps,
  config: GhostrailConfig,
  prompt: string,
  item: WorkItem,
  logger: Logger,
  budget: RunBudget,
): Promise<TriageResult> {
  let workspace: Workspace | undefined;
  const runId = randomUUID();
  try {
    const claimed = await deps.source.claim(item);
    if (!claimed) {
      // Deliberately before the first event: an item whose claim was lost was
      // never worked, and a row for it would be a run that never happened.
      logger.info(`${item.id}: claim lost, skipping`);
      return { itemId: item.id, state: "noop" };
    }
    await emitEvent(deps.events, {
      type: "claimed",
      runId,
      ts: Date.now(),
      itemId: item.id,
      title: item.title,
      kind: TRIAGE_RUN_KIND,
    });

    const source = config.factory.source;
    const branch = branchName(BRANCH_PREFIX, item.id, item.title);
    workspace = await deps.backend.provision({
      repoPath: source ?? deps.repoPath,
      baseBranch: config.factory.baseBranch,
      branch,
      ...(source === undefined ? {} : { clone: true }),
      ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });
    await emitEvent(deps.events, {
      type: "provisioned",
      runId,
      ts: Date.now(),
      backend: config.backend.kind,
      branch,
    });

    if (deps.globalStore !== undefined && config.artifacts.length > 0) {
      await stageArtifacts(deps.backend, workspace, deps.globalStore, config.artifacts, logger);
    }

    await writeCommentThread(deps.source, deps.backend, workspace, item, logger);

    const agentConfig: AgentConfig = {
      kind: config.agent.kind,
      prompt,
      allowedTools: config.agent.allowedTools,
    };
    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: agentConfig,
      guardrails: config.guardrails,
      passKind: "triage",
    });
    budget.charge(outcome.costUsd);
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    const { result, failureKind } = await route(deps, item, workspace, outcome, logger);
    await recordOutcome(deps.events, runId, result, deps.secrets, failureKind);
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`${item.id}: triage errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    const result: TriageResult = { itemId: item.id, state: "failed", error: message };
    await recordOutcome(deps.events, runId, result, deps.secrets, "transient");
    return result;
  } finally {
    if (workspace !== undefined) {
      await ignoreErrors(() => deps.backend.teardown(workspace as Workspace));
    }
  }
}

async function route(
  deps: TriageDeps,
  item: WorkItem,
  workspace: Workspace,
  outcome: AgentOutcome,
  logger: Logger,
): Promise<{ result: TriageResult; failureKind?: FailureKind }> {
  if (outcome.status === "blocked") {
    logger.info(`${item.id}: triage blocked, handing back to a human`);
    const questions = redact(outcome.questions ?? "Triage needs a decision.", deps.secrets);
    await deps.source.comment(item, questions);
    await deps.source.reassignToHuman(item);
    return { result: { itemId: item.id, state: "noop" } };
  }
  if (outcome.status === "failed") {
    const failureKind: FailureKind = outcome.transient === true ? "transient" : "persistent";
    const error = redact(outcome.error ?? "unknown error", deps.secrets);
    await deps.source.comment(item, `Triage failed: ${error}`);
    await deps.source.reset(item);
    return { result: { itemId: item.id, state: "failed", error }, failureKind };
  }

  const raw = await readWorkspaceFile(deps.backend, workspace, TRIAGE_PLAN_PATH);
  if (raw === undefined || raw.trim().length === 0) {
    await deps.source.comment(item, "Triage produced no plan.");
    await deps.source.reset(item);
    return {
      result: { itemId: item.id, state: "failed", error: "no triage plan written" },
      failureKind: "persistent",
    };
  }
  const plan = parseTriagePlan(raw);
  if (plan.status === "invalid") {
    const error = redact(plan.error, deps.secrets);
    await deps.source.comment(item, `Triage plan was invalid: ${error}`);
    await deps.source.reset(item);
    return {
      result: { itemId: item.id, state: "failed", error },
      failureKind: "persistent",
    };
  }
  return { result: await applyTriagePlan(deps.source, item, plan, logger, deps.secrets) };
}

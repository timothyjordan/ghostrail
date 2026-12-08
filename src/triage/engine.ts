import { randomUUID } from "node:crypto";
import { assertSafeWorkspaceRelativePath } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, GhostrailConfig } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import { branchName } from "../loop/branch.js";
import { type RunBudget, createRunBudget } from "../loop/budget.js";
import { writeCommentThread } from "../loop/comments.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type { Agent, Lock, Logger, TriageSource, WorkItem } from "../loop/ports.js";
import { type EventSink, type RunEvent, TRIAGE_RUN_KIND } from "../store/events.js";
import { type TriageResult, applyTriagePlan } from "./apply.js";
import { parseTriagePlan } from "./plan.js";

/** Path, relative to the workspace root, where the triage agent writes its plan. */
export const TRIAGE_PLAN_PATH = ".ghostrail/triage.json";

const BRANCH_PREFIX = "triage";
const nullLogger: Logger = { info: () => {}, warn: () => {} };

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
): Promise<void> {
  const summary = triageSummary(result);
  await emitEvent(sink, {
    type: "outcome",
    runId,
    ts: Date.now(),
    state: result.state,
    ...(result.error === undefined ? {} : { error: result.error }),
    ...(summary === undefined ? {} : { summary }),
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

const MAX_WORKSPACE_READ_BYTES = 1_048_576;
const WORKSPACE_READ_TIMEOUT_MS = 10_000;

async function readWorkspaceFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
): Promise<string | undefined> {
  assertSafeWorkspaceRelativePath(path);
  const script = [
    'p="$1"',
    'd="./$p"',
    "while :; do",
    '  [ ! -L "$d" ] || exit 1',
    '  parent="$(dirname "$d")"',
    '  [ "$parent" = "$d" ] || [ "$parent" = "." ] && break',
    '  d="$parent"',
    "done",
    `[ ! -L "./$p" ] && [ -f "./$p" ] && head -c ${MAX_WORKSPACE_READ_BYTES} "./$p"`,
  ].join("\n");
  const result = await backend.exec(workspace, ["sh", "-c", script, "_", path], {
    timeoutMs: WORKSPACE_READ_TIMEOUT_MS,
  });
  return result.exitCode === 0 && !result.timedOut ? result.stdout : undefined;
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
    const items = eligible.slice(0, config.guardrails.maxItemsPerRun);
    logger.info(`triage: discovered ${eligible.length} item(s), taking ${items.length}`);
    const budget = createRunBudget(
      config.guardrails.maxCostUsdPerRun,
      config.guardrails.budgetUsdPerItem,
    );
    const results = await mapWithConcurrency(items, config.guardrails.concurrency, (item) => {
      if (budget.exhausted()) {
        logger.info(`${item.id}: tick budget exhausted, skipping`);
        return Promise.resolve<TriageResult>({ itemId: item.id, state: "noop" });
      }
      return triageItem(deps, config, triage.prompt, item, logger, budget);
    });
    return { lockAcquired: true, results };
  } finally {
    await deps.lock.release();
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

    const result = await route(deps, item, workspace, outcome, logger);
    await recordOutcome(deps.events, runId, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`${item.id}: triage errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    const result: TriageResult = { itemId: item.id, state: "failed", error: message };
    await recordOutcome(deps.events, runId, result);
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
  outcome: { status: string; questions?: string; error?: string },
  logger: Logger,
): Promise<TriageResult> {
  if (outcome.status === "blocked") {
    logger.info(`${item.id}: triage blocked, handing back to a human`);
    await deps.source.comment(item, outcome.questions ?? "Triage needs a decision.");
    await deps.source.reassignToHuman(item);
    return { itemId: item.id, state: "noop" };
  }
  if (outcome.status === "failed") {
    await deps.source.comment(item, `Triage failed: ${outcome.error ?? "unknown error"}`);
    await deps.source.reset(item);
    return { itemId: item.id, state: "failed", error: outcome.error ?? "unknown error" };
  }

  const raw = await readWorkspaceFile(deps.backend, workspace, TRIAGE_PLAN_PATH);
  if (raw === undefined || raw.trim().length === 0) {
    await deps.source.comment(item, "Triage produced no plan.");
    await deps.source.reset(item);
    return { itemId: item.id, state: "failed", error: "no triage plan written" };
  }
  const plan = parseTriagePlan(raw);
  if (plan.status === "invalid") {
    await deps.source.comment(item, `Triage plan was invalid: ${plan.error}`);
    await deps.source.reset(item);
    return { itemId: item.id, state: "failed", error: plan.error };
  }
  return applyTriagePlan(deps.source, item, plan, logger);
}

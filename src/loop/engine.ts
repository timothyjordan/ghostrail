import type { Backend, Workspace } from "../backend/types.js";
import type { GhostrailConfig } from "../config/schema.js";
import { branchName } from "./branch.js";
import type {
  Agent,
  AgentOutcome,
  Gate,
  Lock,
  Logger,
  Publisher,
  Source,
  WorkItem,
} from "./ports.js";
import type { RunResult, TickResult } from "./record.js";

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
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

/** Branch prefix for factory work. */
const BRANCH_PREFIX = "fix";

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
 * back to a human (blocked), or to a reset (failed/noop). The whole tick runs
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

  const results: RunResult[] = [];
  try {
    const eligible = await deps.source.listEligible();
    const items = eligible.slice(0, config.guardrails.maxItemsPerRun);
    logger.info(`discovered ${eligible.length} eligible item(s), taking ${items.length}`);

    for (const item of items) {
      results.push(await runItem(deps, config, item, logger));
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
): Promise<RunResult> {
  let workspace: Workspace | undefined;
  try {
    const claimed = await deps.source.claim(item);
    if (!claimed) {
      logger.info(`${item.id}: claim lost, skipping`);
      return { itemId: item.id, state: "skipped" };
    }

    workspace = await deps.backend.provision({
      repoPath: deps.repoPath,
      baseBranch: config.factory.baseBranch,
      branch: branchName(BRANCH_PREFIX, item.id, item.title),
    });
    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
    });
    return await route(deps, config, item, workspace, outcome, logger);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`${item.id}: errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    return { itemId: item.id, state: "failed", error: message };
  } finally {
    if (workspace !== undefined) {
      await ignoreErrors(() => deps.backend.teardown(workspace as Workspace));
    }
  }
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
    case "noop":
      logger.info(`${item.id}: no change`);
      return { itemId: item.id, state: "noop" };

    case "blocked":
      logger.info(`${item.id}: blocked, handing back to a human`);
      await deps.source.comment(item, outcome.questions);
      await deps.source.reassignToHuman(item);
      await deps.source.reset(item);
      return { itemId: item.id, state: "blocked", summary: outcome.questions };

    case "failed":
      logger.info(`${item.id}: agent failed, resetting`);
      await deps.source.comment(item, outcome.error);
      await deps.source.reset(item);
      return { itemId: item.id, state: "failed", error: outcome.error };

    case "done":
      return routeDone(deps, config, item, workspace, outcome.summary, logger);
  }
}

async function routeDone(
  deps: LoopDeps,
  config: GhostrailConfig,
  item: WorkItem,
  workspace: Workspace,
  summary: string,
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
    const pr = await deps.publisher.openPullRequest(item, workspace, summary);
    logger.info(`${item.id}: opened ${pr.url}`);
    return { itemId: item.id, state: "done", summary, gate, prUrl: pr.url };
  }

  if (!config.output.openPr) {
    return { itemId: item.id, state: "done", summary };
  }
  const pr = await deps.publisher.openPullRequest(item, workspace, summary);
  logger.info(`${item.id}: opened ${pr.url}`);
  return { itemId: item.id, state: "done", summary, prUrl: pr.url };
}

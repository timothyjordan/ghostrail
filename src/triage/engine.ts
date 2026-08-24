import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, GhostrailConfig } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import { branchName } from "../loop/branch.js";
import { writeCommentThread } from "../loop/comments.js";
import { mapWithConcurrency } from "../loop/concurrency.js";
import type { Agent, Lock, Logger, TriageSource, WorkItem } from "../loop/ports.js";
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
}

async function readWorkspaceFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
): Promise<string | undefined> {
  const result = await backend.exec(workspace, ["cat", path]);
  return result.exitCode === 0 ? result.stdout : undefined;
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
    const results = await mapWithConcurrency(items, config.guardrails.concurrency, (item) =>
      triageItem(deps, config, triage.prompt, item, logger),
    );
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
): Promise<TriageResult> {
  let workspace: Workspace | undefined;
  try {
    const claimed = await deps.source.claim(item);
    if (!claimed) {
      logger.info(`${item.id}: claim lost, skipping`);
      return { itemId: item.id, state: "noop" };
    }

    const source = config.factory.source;
    workspace = await deps.backend.provision({
      repoPath: source ?? deps.repoPath,
      baseBranch: config.factory.baseBranch,
      branch: branchName(BRANCH_PREFIX, item.id, item.title),
      ...(source === undefined ? {} : { clone: true }),
      ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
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
    });

    return await route(deps, item, workspace, outcome, logger);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`${item.id}: triage errored, resetting: ${message}`);
    await ignoreErrors(() => deps.source.reset(item));
    return { itemId: item.id, state: "failed", error: message };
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

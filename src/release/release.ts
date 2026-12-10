import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import { FileLock } from "../lock/file-lock.js";
import type { Agent, AgentOutcome, Lock, Logger, WorkItem } from "../loop/ports.js";
import { redactSecrets } from "../secrets/redact.js";
import { atomicWriteFile } from "../store/atomic-write.js";
import { type EventSink, emitEvent } from "../store/events.js";

/**
 * The release pass: an agent-invoked run whose job is to cut a release, on
 * an explicit request only, never on a schedule. See
 * specs/release-pass.spec.md.
 */

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

/** A release has no tracker item behind it; every run uses this fixed pair. */
const RELEASE_ITEM: WorkItem = { id: "release", title: "cut a release" };

/** The pending-release marker file, inside a ghostrail's state directory. */
export const RELEASE_REQUEST_FILE = "release-request.json";

/** A queued release: minted once, then either picked up by `watch` or run inline. */
export interface ReleaseRequest {
  runId: string;
  requestedAt: number;
}

function requestPath(stateDir: string): string {
  return join(stateDir, RELEASE_REQUEST_FILE);
}

/** Read the pending release request, or undefined when there is none (or it is unreadable). */
export async function readReleaseRequest(stateDir: string): Promise<ReleaseRequest | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(requestPath(stateDir), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { runId, requestedAt } = parsed as Record<string, unknown>;
  if (typeof runId !== "string" || runId.length === 0) return undefined;
  if (typeof requestedAt !== "number") return undefined;
  return { runId, requestedAt };
}

/** Persist the pending release request so any process reading this state dir sees it. */
export async function writeReleaseRequest(
  stateDir: string,
  request: ReleaseRequest,
): Promise<void> {
  await atomicWriteFile(requestPath(stateDir), `${JSON.stringify(request)}\n`);
}

/** Clear the pending release request. Idempotent: clearing an absent one is not an error. */
export async function clearReleaseRequest(stateDir: string): Promise<void> {
  await rm(requestPath(stateDir), { force: true });
}

/** Everything one release run needs. */
export interface ReleaseDeps {
  repoPath: string;
  /** Optional `[factory].source` URL/path to clone from instead of `repoPath`. */
  source?: string;
  backend: Backend;
  agent: Agent;
  /** The branch a release lands on directly, e.g. "main". */
  baseBranch: string;
  /**
   * The configured container image, carried through to the workspace this pass
   * provisions. Without it the container backend falls back to its own default
   * (`alpine:3`), which has no git, no node, and no claude, so every release
   * run died on the first command it ran (TJ-1711).
   */
  image?: string;
  /** Optional global store for staging shared artifacts into the workspace. */
  globalStore?: GlobalStore;
  /** Optional artifact names from `[artifacts]` to stage into the workspace. */
  artifacts?: readonly string[];
  /** Host path to the composed Claude profile, staged into the workspace. */
  claudeProfileDir?: string;
  logger?: Logger;
  /** Optional run-event sink (the store). Omit to record nothing. */
  events?: EventSink;
  /** Secret values to redact from persisted outcome and error output. */
  secrets?: readonly string[];
  /** Optional per-repo lock preventing concurrent passes from colliding. */
  lock?: Lock;
  /** Where this ghostrail's state lives; the pending-request marker lives here too. */
  stateDir: string;
}

export interface ReleaseRunConfig {
  /** The release prompt already swapped in for `config.agent.prompt`. */
  agent: AgentConfig;
  guardrails: Guardrails;
}

/** Release's own states, mirroring respond's "responded" (not "done"). */
export type ReleaseState = "released" | "blocked" | "noop" | "failed" | "queued";

export interface ReleaseResult {
  runId: string;
  state: ReleaseState;
  summary?: string;
}

function routeRelease(
  runId: string,
  outcome: AgentOutcome,
  secrets?: readonly string[],
): ReleaseResult {
  switch (outcome.status) {
    case "blocked":
      return { runId, state: "blocked", summary: redact(outcome.questions, secrets) };
    case "failed":
      return { runId, state: "failed", summary: redact(outcome.error, secrets) };
    case "noop":
      return outcome.reason === undefined
        ? { runId, state: "noop" }
        : { runId, state: "noop", summary: redact(outcome.reason, secrets) };
    case "done":
      return { runId, state: "released", summary: redact(outcome.summary, secrets) };
  }
}

/**
 * Run one release for `runId`, attached directly to the base branch: provision,
 * run the agent, and fold its outcome into the run's events. The release
 * prompt owns its own git operations (commit, tag, push) rather than handing a
 * diff back for the factory to commit, since bumping the version and pushing
 * the tag *is* the release; there is no separate commit-and-push step here,
 * unlike the respond pass.
 */
async function runRelease(
  deps: ReleaseDeps,
  config: ReleaseRunConfig,
  runId: string,
): Promise<ReleaseResult> {
  const logger = deps.logger ?? nullLogger;
  let workspace: Workspace | undefined;
  try {
    workspace = await deps.backend.provision({
      repoPath: deps.source ?? deps.repoPath,
      baseBranch: deps.baseBranch,
      branch: deps.baseBranch,
      mode: "attach",
      ...(deps.source === undefined ? {} : { clone: true }),
      // The configured image, not the backend's default: this pass runs git and
      // the agent inside the workspace and the default has neither (TJ-1711).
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
    await emitEvent(deps.events, {
      type: "provisioned",
      runId,
      ts: Date.now(),
      backend: workspace.backend,
      branch: workspace.branch,
    });

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item: RELEASE_ITEM,
      agent: config.agent,
      guardrails: config.guardrails,
      passKind: "release",
    });
    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    const result = routeRelease(runId, outcome, deps.secrets);
    const summary = result.summary === undefined ? undefined : redact(result.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: result.state,
      ...(result.state === "failed" && summary !== undefined ? { error: summary } : {}),
      ...(result.state !== "failed" && summary !== undefined ? { summary } : {}),
    });
    logger.info(`release: ${result.state}`);
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`release: errored: ${message}`);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "failed",
      error: message,
    });
    return { runId, state: "failed", summary: message };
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

const STALE_MALFORMED_REQUEST_MS = 5_000;
const RECLAIM_LOCK_TTL_MS = 10_000;
const RECLAIM_LOCK_WAIT_MS = 2_000;

async function tryLink(tmp: string, target: string): Promise<boolean> {
  try {
    await link(tmp, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function acquireReclaimLock(lock: FileLock): Promise<boolean> {
  const deadline = Date.now() + RECLAIM_LOCK_WAIT_MS;
  while (!(await lock.acquire())) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10 + Math.floor(Math.random() * 15)));
  }
  return true;
}

/**
 * Queue a release: mint a run id, atomically publish `release-request.json`
 * via a temp file + `link()`, and only if this caller created the file emit
 * its `claimed` event (so it shows up `in-progress` in the store immediately,
 * before anything has actually run it). Idempotent: a request already pending
 * is returned as-is without emitting a duplicate `claimed` event, so two
 * triggers (another dashboard click, a concurrent `ghostrail release`) never
 * open two rows for the same release.
 */
export async function requestRelease(
  stateDir: string,
  events: EventSink | undefined,
): Promise<ReleaseRequest> {
  await mkdir(stateDir, { recursive: true });
  const target = requestPath(stateDir);
  const request: ReleaseRequest = { runId: randomUUID(), requestedAt: Date.now() };
  const body = `${JSON.stringify(request)}\n`;
  const tmp = join(stateDir, `${RELEASE_REQUEST_FILE}.tmp-${process.pid}-${randomUUID()}`);

  let published = false;
  try {
    await atomicWriteFile(tmp, body);
    // Publish atomically with link() so target never appears empty or
    // half-written to a concurrent caller.
    published = await tryLink(tmp, target);

    if (!published) {
      const existing = await readReleaseRequest(stateDir);
      if (existing !== undefined) return existing;

      let ageMs: number | undefined;
      try {
        ageMs = Date.now() - (await stat(target)).mtimeMs;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          // Cleared between EEXIST and stat; try publishing once more.
          published = await tryLink(tmp, target);
          if (!published) {
            const after = await readReleaseRequest(stateDir);
            if (after !== undefined) return after;
            throw new Error(`existing release request file at ${target} is unreadable`);
          }
        } else {
          throw error;
        }
      }

      if (!published && ageMs !== undefined) {
        if (ageMs < STALE_MALFORMED_REQUEST_MS) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const retry = await readReleaseRequest(stateDir);
          if (retry !== undefined) return retry;
          throw new Error(`existing release request file at ${target} is unreadable`);
        }
        // Stale malformed file (>= 5s old): guard removal under a short-lived
        // FileLock so two concurrent callers cannot clobber each other's fresh
        // valid request.
        const reclaimLock = new FileLock(
          join(stateDir, ".release-request-reclaim"),
          RECLAIM_LOCK_TTL_MS,
        );
        if (!(await acquireReclaimLock(reclaimLock))) {
          const winner = await readReleaseRequest(stateDir);
          if (winner !== undefined) return winner;
          throw new Error(`existing release request file at ${target} is unreadable`);
        }
        try {
          const current = await readReleaseRequest(stateDir);
          if (current !== undefined) return current;
          let stillStale = false;
          try {
            stillStale = Date.now() - (await stat(target)).mtimeMs >= STALE_MALFORMED_REQUEST_MS;
          } catch (statError) {
            if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
          }
          if (stillStale) {
            await rm(target, { force: true });
          }
          published = await tryLink(tmp, target);
          if (!published) {
            const winner = await readReleaseRequest(stateDir);
            if (winner !== undefined) return winner;
            throw new Error(`existing release request file at ${target} is unreadable`);
          }
        } finally {
          await reclaimLock.release();
        }
      }
    }
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }

  await emitEvent(events, {
    type: "claimed",
    runId: request.runId,
    ts: request.requestedAt,
    itemId: RELEASE_ITEM.id,
    title: RELEASE_ITEM.title,
    kind: "release",
  });
  return request;
}

/**
 * The `watch` pass: act on a pending release request, if there is one.
 * Checked on every base tick (release has no `every` of its own, see
 * specs/release-pass.spec.md), so this is a single file read on every tick
 * that has nothing queued, returning `undefined` rather than running anything.
 */
export async function releaseTick(
  deps: ReleaseDeps,
  config: ReleaseRunConfig,
): Promise<ReleaseResult | undefined> {
  const logger = deps.logger ?? nullLogger;
  if ((await readReleaseRequest(deps.stateDir)) === undefined) return undefined;
  if (deps.lock !== undefined) {
    const acquired = await deps.lock.acquire();
    if (!acquired) {
      logger.warn("another tick holds the lock; skipping");
      return undefined;
    }
  }
  try {
    const request = await readReleaseRequest(deps.stateDir);
    if (request === undefined) return undefined;
    await clearReleaseRequest(deps.stateDir);
    return await runRelease(deps, config, request.runId);
  } finally {
    if (deps.lock !== undefined) {
      await deps.lock.release();
    }
  }
}

/**
 * `ghostrail release`: run one release now, in this process. Continues a
 * request already pending (so it never opens a second row alongside a
 * dashboard-queued one) rather than always starting fresh. If another pass
 * already holds the repo lock, leaves `release-request.json` on disk so
 * `watch` picks it up on the next pass and returns `state: "queued"`.
 */
export async function releaseNow(
  deps: ReleaseDeps,
  config: ReleaseRunConfig,
): Promise<ReleaseResult> {
  const logger = deps.logger ?? nullLogger;
  const request = await requestRelease(deps.stateDir, deps.events);
  if (deps.lock !== undefined) {
    const acquired = await deps.lock.acquire();
    if (!acquired) {
      const stillPending = await readReleaseRequest(deps.stateDir);
      if (stillPending !== undefined) {
        logger.warn("another tick holds the lock; queued release for the next watch pass");
        return {
          runId: stillPending.runId,
          state: "queued",
          summary: "another tick holds the lock; queued release for the next watch pass",
        };
      }
      logger.warn("release request is already being handled by another pass");
      return {
        runId: request.runId,
        state: "noop",
        summary: "release request is already being handled by another pass",
      };
    }
  }
  try {
    const pending = await readReleaseRequest(deps.stateDir);
    if (pending === undefined) {
      logger.warn("release request is already being handled by another pass");
      return {
        runId: request.runId,
        state: "noop",
        summary: "release request is already being handled by another pass",
      };
    }
    await clearReleaseRequest(deps.stateDir);
    return await runRelease(deps, config, pending.runId);
  } finally {
    if (deps.lock !== undefined) {
      await deps.lock.release();
    }
  }
}

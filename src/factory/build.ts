import { join } from "node:path";
import { createAgent, getAgentConnector } from "../agent/registry.js";
import { ContainerBackend } from "../backend/container.js";
import { LocalWorktreeBackend } from "../backend/local-worktree.js";
import { spawnCollect } from "../backend/proc.js";
import type { Backend } from "../backend/types.js";
import type { GhostrailConfig } from "../config/schema.js";
import { CommandGate } from "../gate/gate.js";
import type { GlobalStore } from "../global/store.js";
import { FileLearnStateStore, type LearnDeps, type LearnRunConfig } from "../learn/index.js";
import type { LoopDeps } from "../loop/engine.js";
import type { Lock, Logger, Source } from "../loop/ports.js";
import { GhHost, type GhRunner, parseRepoSlug } from "../publish/gh.js";
import { GitHubPublisher } from "../publish/github-publisher.js";
import type { ReleaseDeps, ReleaseRunConfig } from "../release/release.js";
import { resolveIgnoredAuthors } from "../respond/authors.js";
import { FileCiFixQueueStore } from "../respond/ci-fix-queue.js";
import { FileGreenGateStore } from "../respond/green-gate-store.js";
import type { RespondConfig, RespondDeps } from "../respond/respond.js";
import { FileWatermarkStore } from "../respond/store.js";
import { DEFAULT_FORWARD_ENV } from "../secrets/known.js";
import { GitHubIssuesSource } from "../source/github.js";
import { LinearSource, createFetchRequester } from "../source/linear.js";
import { FileStore } from "../store/file-store.js";
import type { TriageDeps } from "../triage/engine.js";

/**
 * The store directory a ghostrail used to keep inside its checkout.
 *
 * Kept only so a checkout that still has one can be carried over; nothing
 * writes here any more. See `stateDirFor` for where state lives now.
 */
export const STORE_DIR = ".factory";

export { DEFAULT_FORWARD_ENV };

/** Runtime inputs the config cannot supply: paths, secrets, and injectables. */
export interface BuildContext {
  /** Absolute path to the checkout the factory operates on. */
  repoPath: string;
  /**
   * Where worktrees are made from, when that is not the operator's checkout.
   *
   * Separate from `repoPath` because they answer different questions.
   * `repoPath` is where a human's clone is, and is what `gh` runs in; this is
   * ghostrail's own bare clone, which has no working tree and would be a poor
   * place to run anything that expects one.
   */
  workRepoPath?: string;
  /**
   * Where this repo's state lives, outside the checkout and keyed by the repo's
   * identity. Runs, events, artifacts, and respond watermarks all land here, so
   * two clones of one repo share one history instead of splitting it.
   */
  stateDir: string;
  /** Linear personal API key (from the environment, never the config). */
  linearApiKey: string;
  /** The global lock instance. */
  lock: Lock;
  /** Bot logins whose PR comments the respond pass ignores. */
  selfLogins?: readonly string[];
  /** Global store for staging shared artifacts. */
  globalStore?: GlobalStore;
  /** ghostrail Claude profile dir; when set the agent runs against it, not the user's config. */
  claudeProfileDir?: string;
  /**
   * Host directory the config in use was actually read from, when that is
   * outside `repoPath` (a greenroom directory). Set, the agent reads its
   * prompt file from here instead of from the provisioned workspace.
   */
  promptSourceDir?: string;
  /**
   * `owner/repo` for `gh` to target explicitly. Needed when the host has no
   * checkout (fully-ephemeral runs) or the branch was pushed from a container.
   */
  repoSlug?: string;
  /** Secret values to redact from persisted or posted failure output. */
  secrets?: readonly string[];
  logger?: Logger;
  fetchImpl?: typeof fetch;
  ghRunner?: GhRunner;
}

/**
 * Shared non-agent credential names forwarded into containers by default.
 * Deliberately excludes `LINEAR_API_KEY` (Linear API calls run on the host) and
 * agent-specific credentials (which `containerForwardEnv` adds only for the
 * active connector).
 */
export const CONTAINER_DEFAULT_FORWARD_ENV: readonly string[] = ["GH_TOKEN", "GITHUB_TOKEN"];

/** Resolve the host env var names forwarded into a container for `agentKind` plus any operator-configured `[backend].forward_env`. */
export function containerForwardEnv(
  agentKind: GhostrailConfig["agent"]["kind"],
  operatorForwardEnv: readonly string[] = [],
): string[] {
  const connector = getAgentConnector(agentKind);
  const defaults = Array.from(
    new Set([...(connector?.capabilities.authEnvVars ?? []), ...CONTAINER_DEFAULT_FORWARD_ENV]),
  ).filter((key) => key !== "LINEAR_API_KEY");
  return Array.from(new Set([...defaults, ...operatorForwardEnv]));
}

/** Construct the isolation backend named by the config. */
export function buildBackend(config: GhostrailConfig, logger?: Logger): Backend {
  const onWarn = logger === undefined ? undefined : (message: string) => logger.warn(message);
  switch (config.backend.kind) {
    case "local-worktree":
      return new LocalWorktreeBackend(onWarn === undefined ? {} : { onWarn });
    case "container": {
      const forwardEnv = containerForwardEnv(config.agent.kind, config.backend.forwardEnv);
      return new ContainerBackend({
        forwardEnv,
        ...(config.backend.mounts === undefined ? {} : { mounts: config.backend.mounts }),
        ...(onWarn === undefined ? {} : { onWarn }),
      });
    }
    default:
      throw new Error(
        `backend "${config.backend.kind}" is not available yet (Phase 0 ships local-worktree and container)`,
      );
  }
}

function buildAgent(config: GhostrailConfig, ctx: BuildContext) {
  return createAgent(config.agent, {
    ...(ctx.claudeProfileDir === undefined ? {} : { profileDir: ctx.claudeProfileDir }),
    ...(ctx.promptSourceDir === undefined ? {} : { promptSourceDir: ctx.promptSourceDir }),
    ...(config.backend.forwardEnv === undefined
      ? {}
      : { extraForwardEnv: config.backend.forwardEnv }),
    ...(ctx.logger === undefined ? {} : { onWarning: (message) => ctx.logger?.warn(message) }),
  });
}

/** Construct the tracker source named by the config. */
export function buildSource(config: GhostrailConfig, ctx: BuildContext): Source {
  if (config.source.kind === "linear") {
    if (config.source.team.length === 0) {
      throw new Error('source.team is required for the Linear source (the team key, e.g. "TJ")');
    }
    const requester = createFetchRequester(ctx.linearApiKey, undefined, ctx.fetchImpl ?? fetch);
    return new LinearSource(requester, {
      team: config.source.team,
      ...(config.source.project === undefined ? {} : { project: config.source.project }),
      eligible: config.source.eligible,
      ...(config.source.inProgressState === undefined
        ? {}
        : { inProgressState: config.source.inProgressState }),
      ...(config.source.resetState === undefined ? {} : { resetState: config.source.resetState }),
      maxItems: config.guardrails.maxItemsPerRun,
    });
  }
  if (config.source.kind === "github-issues") {
    const repoSlug = config.source.repo ?? ctx.repoSlug;
    const humanAssignee = config.source.humanAssignee ?? config.review?.notifyAssignee;
    return new GitHubIssuesSource(ctx.ghRunner ?? repoGhRunner(ctx.repoPath), {
      ...(repoSlug === undefined ? {} : { repo: repoSlug }),
      eligible: config.source.eligible,
      ...(config.source.inProgressLabel === undefined
        ? {}
        : { inProgressLabel: config.source.inProgressLabel }),
      ...(humanAssignee === undefined ? {} : { humanAssignee }),
      maxItems: config.guardrails.maxItemsPerRun,
      ...(ctx.logger === undefined ? {} : { onWarn: (message) => ctx.logger?.warn(message) }),
    });
  }
  throw new Error(
    `source "${config.source.kind}" is not available yet (supported: linear, github-issues)`,
  );
}

/** Default timeout for `gh` CLI calls run by `repoGhRunner` (60s). */
export const DEFAULT_GH_TIMEOUT_MS = 60_000;

/** A gh runner that shells out to `gh` in the repo directory. */
export function repoGhRunner(
  repoPath: string,
  timeoutMs: number = DEFAULT_GH_TIMEOUT_MS,
): GhRunner {
  return (args) => spawnCollect(["gh", ...args], { cwd: repoPath, timeoutMs });
}

/**
 * Resolve the `owner/repo` slug for `gh` to target explicitly: from
 * `[factory].source` when it is a recognizable remote, otherwise from the local
 * repo's `origin` remote. Returns undefined when neither yields a slug, in which
 * case `gh` falls back to inferring the repo from the local checkout.
 */
export async function resolveRepoSlug(
  config: GhostrailConfig | undefined,
  repoPath: string,
): Promise<string | undefined> {
  const source = config?.factory.source;
  if (source !== undefined) {
    const fromSource = parseRepoSlug(source);
    if (fromSource !== undefined) return fromSource;
  }
  const origin = await spawnCollect(["git", "-C", repoPath, "remote", "get-url", "origin"]);
  return origin.exitCode === 0 ? parseRepoSlug(origin.stdout) : undefined;
}

/** Assemble the loop dependencies for `ghostrail run`. */
export function buildLoopDeps(config: GhostrailConfig, ctx: BuildContext): LoopDeps {
  const backend = buildBackend(config, ctx.logger);
  const host = new GhHost(ctx.ghRunner ?? repoGhRunner(ctx.repoPath), ctx.repoSlug);
  const publisher = new GitHubPublisher(backend, host, {
    baseBranch: config.factory.baseBranch,
    draft: config.output.draft || (config.review?.openAsDraftUntilGreen ?? false),
    ...(config.output.openAsDraftThenReady === undefined
      ? {}
      : { openAsDraftThenReady: config.output.openAsDraftThenReady }),
    commitType: config.output.commitType,
    signoff: config.output.signoff ?? false,
    ...(config.output.allowedPaths === undefined
      ? {}
      : { allowedPaths: config.output.allowedPaths }),
    ...(config.output.forbiddenPaths === undefined
      ? {}
      : { forbiddenPaths: config.output.forbiddenPaths }),
    ...(ctx.logger === undefined ? {} : { onWarn: (message) => ctx.logger?.warn(message) }),
    ...(ctx.repoSlug === undefined ? {} : { repoSlug: ctx.repoSlug }),
  });
  // One store instance for both the write side (events) and the read side
  // (history) the retry decision needs, so a run's own failure is visible to
  // the very next tick's discovery.
  const store = new FileStore(ctx.stateDir);
  return {
    repoPath: ctx.workRepoPath ?? ctx.repoPath,
    source: buildSource(config, ctx),
    backend,
    agent: buildAgent(config, ctx),
    gate: new CommandGate({
      ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
      ...(config.backend.forwardEnv === undefined ? {} : { forwardEnv: config.backend.forwardEnv }),
    }),
    publisher,
    lock: ctx.lock,
    events: store,
    history: store,
    ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(ctx.claudeProfileDir === undefined ? {} : { claudeProfileDir: ctx.claudeProfileDir }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  };
}

/** Assemble the triage dependencies for `ghostrail triage`. */
export function buildTriageDeps(config: GhostrailConfig, ctx: BuildContext): TriageDeps {
  if (config.triage === undefined) {
    throw new Error("triage requires a [triage] config section");
  }
  let source: LinearSource | GitHubIssuesSource;
  if (config.source.kind === "linear") {
    if (config.source.team.length === 0) {
      throw new Error('source.team is required for the Linear source (the team key, e.g. "TJ")');
    }
    const requester = createFetchRequester(ctx.linearApiKey, undefined, ctx.fetchImpl ?? fetch);
    source = new LinearSource(requester, {
      team: config.source.team,
      ...(config.source.project === undefined ? {} : { project: config.source.project }),
      // The triage queue is its own eligibility filter, separate from the fix queue.
      // Do not forward source.resetState here: triage resets to triage.eligible.state
      // so a failed triage item stays in the triage queue instead of moving to the fix queue.
      eligible: config.triage.eligible,
      ...(config.source.inProgressState === undefined
        ? {}
        : { inProgressState: config.source.inProgressState }),
      maxItems: config.guardrails.maxItemsPerRun,
    });
  } else if (config.source.kind === "github-issues") {
    const repoSlug = config.source.repo ?? ctx.repoSlug;
    const humanAssignee = config.source.humanAssignee ?? config.review?.notifyAssignee;
    const removeLabelsOnDecompose =
      config.triage.eligible.assignee !== "me" && config.triage.eligible.labels.length > 0
        ? config.triage.eligible.labels
        : undefined;
    source = new GitHubIssuesSource(ctx.ghRunner ?? repoGhRunner(ctx.repoPath), {
      ...(repoSlug === undefined ? {} : { repo: repoSlug }),
      eligible: config.triage.eligible,
      ...(config.source.inProgressLabel === undefined
        ? {}
        : { inProgressLabel: config.source.inProgressLabel }),
      ...(humanAssignee === undefined ? {} : { humanAssignee }),
      ...(removeLabelsOnDecompose === undefined ? {} : { removeLabelsOnDecompose }),
      maxItems: config.guardrails.maxItemsPerRun,
      ...(ctx.logger === undefined ? {} : { onWarn: (message) => ctx.logger?.warn(message) }),
    });
  } else {
    throw new Error(
      `triage source "${config.source.kind}" is not available yet (supported: linear, github-issues)`,
    );
  }
  // Same store the fix loop writes to, shared across events and history so a
  // triage pass appears on the board and its failures feed retry backoff.
  const store = new FileStore(ctx.stateDir);
  return {
    repoPath: ctx.workRepoPath ?? ctx.repoPath,
    source,
    backend: buildBackend(config, ctx.logger),
    agent: buildAgent(config, ctx),
    lock: ctx.lock,
    events: store,
    history: store,
    ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(ctx.claudeProfileDir === undefined ? {} : { claudeProfileDir: ctx.claudeProfileDir }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  };
}

/** Assemble the respond dependencies + config for `ghostrail respond`. */
export function buildRespondDeps(
  config: GhostrailConfig,
  ctx: BuildContext,
): { deps: RespondDeps; config: RespondConfig } {
  const backend = buildBackend(config, ctx.logger);
  const host = new GhHost(ctx.ghRunner ?? repoGhRunner(ctx.repoPath), ctx.repoSlug);
  const respondStore = new FileStore(ctx.stateDir);
  const deps: RespondDeps = {
    repoPath: ctx.workRepoPath ?? ctx.repoPath,
    ...(config.factory.source === undefined ? {} : { repoSource: config.factory.source }),
    host,
    backend,
    agent: buildAgent(config, ctx),
    watermarks: new FileWatermarkStore(join(ctx.stateDir, "watermarks.json")),
    ciFixQueue: new FileCiFixQueueStore(join(ctx.stateDir, "ci-fix-queue.json")),
    greenGateStore: new FileGreenGateStore(join(ctx.stateDir, "green-gate.json")),
    gate: new CommandGate({
      ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
      ...(config.backend.forwardEnv === undefined ? {} : { forwardEnv: config.backend.forwardEnv }),
    }),
    lock: ctx.lock,
    baseBranch: config.factory.baseBranch,
    // The same image the fix loop runs in. Omitted, the container backend uses
    // its own default, which carries no git and no agent (TJ-1680).
    ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
    // Fold in tracker (Linear) comments too, not just PR comments.
    source: buildSource(config, ctx),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(config.artifacts.length === 0 ? {} : { artifacts: config.artifacts }),
    // One store, read and written: the sink records the pass, and the lookup
    // finds the row the item already has so the pass continues it (TJ-1665).
    events: respondStore,
    runs: respondStore,
    ...(ctx.claudeProfileDir === undefined ? {} : { claudeProfileDir: ctx.claudeProfileDir }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
  };
  const respondConfig: RespondConfig = {
    label: "ghostrail",
    selfLogins: ctx.selfLogins ?? [],
    // Use the dedicated respond prompt when configured; fall back to the work
    // prompt otherwise (which won't reference the feedback file, so set [respond]).
    agent:
      config.respond === undefined
        ? config.agent
        : { ...config.agent, prompt: config.respond.prompt },
    guardrails: config.guardrails,
    ...(config.review === undefined ? {} : { review: config.review }),
    gateCommands: config.gate.commands,
    ...(config.respond?.allowedAuthors === undefined
      ? {}
      : { allowedAuthors: config.respond.allowedAuthors }),
    ...(config.respond?.allowedAssociations === undefined
      ? {}
      : { allowedAssociations: config.respond.allowedAssociations }),
    ...(config.respond?.ack === undefined ? {} : { ack: config.respond.ack }),
    ...(config.output.allowedPaths === undefined
      ? {}
      : { allowedPaths: config.output.allowedPaths }),
    ...(config.output.forbiddenPaths === undefined
      ? {}
      : { forbiddenPaths: config.output.forbiddenPaths }),
    signoff: config.output.signoff ?? false,
  };
  return { deps, config: respondConfig };
}

/** Assemble the release dependencies + config for `ghostrail release`. */
export function buildReleaseDeps(
  config: GhostrailConfig,
  ctx: BuildContext,
): { deps: ReleaseDeps; config: ReleaseRunConfig } {
  if (config.release === undefined) {
    throw new Error("release requires a [release] config section");
  }
  const deps: ReleaseDeps = {
    repoPath: ctx.workRepoPath ?? ctx.repoPath,
    ...(config.factory.source === undefined ? {} : { source: config.factory.source }),
    backend: buildBackend(config, ctx.logger),
    agent: buildAgent(config, ctx),
    baseBranch: config.factory.baseBranch,
    lock: ctx.lock,
    events: new FileStore(ctx.stateDir),
    stateDir: ctx.stateDir,
    // The same image the fix loop runs in. Omitted, the container backend uses
    // its own default, which carries no git and no agent (TJ-1711).
    ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(config.artifacts.length === 0 ? {} : { artifacts: config.artifacts }),
    ...(ctx.claudeProfileDir === undefined ? {} : { claudeProfileDir: ctx.claudeProfileDir }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
  };
  const releaseConfig: ReleaseRunConfig = {
    agent: { ...config.agent, prompt: config.release.prompt },
    guardrails: config.guardrails,
  };
  return { deps, config: releaseConfig };
}

/** Assemble the learn dependencies and config for `ghostrail learn`. */
export function buildLearnDeps(
  config: GhostrailConfig,
  ctx: BuildContext,
): { deps: LearnDeps; config: LearnRunConfig } {
  if (config.learn === undefined) {
    throw new Error("learn requires a [learn] config section");
  }
  const backend = buildBackend(config, ctx.logger);
  const host = new GhHost(ctx.ghRunner ?? repoGhRunner(ctx.repoPath), ctx.repoSlug);
  let trackerSource: Source | undefined;
  if (config.source.kind !== "linear" || ctx.linearApiKey.length > 0) {
    try {
      trackerSource = buildSource(config, ctx);
    } catch {
      // Tracker comment lookup is best-effort for learn; proceed without it.
    }
  }
  const deps: LearnDeps = {
    repoPath: ctx.workRepoPath ?? ctx.repoPath,
    ...(config.factory.source === undefined ? {} : { source: config.factory.source }),
    backend,
    agent: buildAgent(config, ctx),
    host,
    ...(trackerSource === undefined ? {} : { trackerSource }),
    gate: new CommandGate({
      ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
      ...(config.backend.forwardEnv === undefined ? {} : { forwardEnv: config.backend.forwardEnv }),
    }),
    baseBranch: config.factory.baseBranch,
    lock: ctx.lock,
    events: new FileStore(ctx.stateDir),
    learnState: new FileLearnStateStore(join(ctx.stateDir, "learn-state.json")),
    ...(config.backend.image === undefined ? {} : { image: config.backend.image }),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(config.artifacts.length === 0 ? {} : { artifacts: config.artifacts }),
    ...(ctx.claudeProfileDir === undefined ? {} : { claudeProfileDir: ctx.claudeProfileDir }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    ...(ctx.secrets === undefined ? {} : { secrets: ctx.secrets }),
  };
  const ignoredAuthors = resolveIgnoredAuthors({
    sourceKind: config.source.kind,
    ...(config.respond === undefined ? {} : { configured: config.respond.ignoreAuthors }),
    ...(config.review === undefined ? {} : { reviewers: config.review.reviewers }),
    ...(ctx.selfLogins === undefined ? {} : { env: ctx.selfLogins.join(",") }),
  });
  const learnConfig: LearnRunConfig = {
    learn: config.learn,
    agent: { ...config.agent, prompt: config.learn.prompt },
    guardrails: config.guardrails,
    gateCommands: config.gate.commands,
    sourceKind: config.source.kind,
    ...(config.source.team.length > 0 ? { sourceTeam: config.source.team } : {}),
    ignoredAuthors,
    signoff: config.output.signoff ?? false,
  };
  return { deps, config: learnConfig };
}

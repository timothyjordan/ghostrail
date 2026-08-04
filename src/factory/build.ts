import { join } from "node:path";
import { ClaudeCodeAgent } from "../agent/claude-code.js";
import { ContainerBackend } from "../backend/container.js";
import { LocalWorktreeBackend } from "../backend/local-worktree.js";
import { spawnCollect } from "../backend/proc.js";
import type { Backend } from "../backend/types.js";
import type { GhostrailConfig } from "../config/schema.js";
import { CommandGate } from "../gate/gate.js";
import type { GlobalStore } from "../global/store.js";
import type { LoopDeps } from "../loop/engine.js";
import type { Lock, Logger, Source } from "../loop/ports.js";
import { GhHost, type GhRunner } from "../publish/gh.js";
import { GitHubPublisher } from "../publish/github-publisher.js";
import type { RespondConfig, RespondDeps } from "../respond/respond.js";
import { FileWatermarkStore } from "../respond/store.js";
import { LinearSource, createFetchRequester } from "../source/linear.js";
import { FileStore } from "../store/file-store.js";

/** The store directory inside a repo (gitignored). */
export const STORE_DIR = ".factory";

/**
 * Host env names forwarded into every container `docker exec` by default, so the
 * agent and gate have the credentials they need. Only names are configured;
 * values come from the process environment (after the secrets loader has applied
 * them), and unset names are simply skipped. The container inherits nothing else.
 */
export const DEFAULT_FORWARD_ENV: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "LINEAR_API_KEY",
];

/** Runtime inputs the config cannot supply: paths, secrets, and injectables. */
export interface BuildContext {
  /** Absolute path to the repo the factory operates on. */
  repoPath: string;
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
  logger?: Logger;
  fetchImpl?: typeof fetch;
  ghRunner?: GhRunner;
}

/** Construct the isolation backend named by the config. */
export function buildBackend(config: GhostrailConfig): Backend {
  switch (config.backend.kind) {
    case "local-worktree":
      return new LocalWorktreeBackend();
    case "container":
      return new ContainerBackend({ forwardEnv: DEFAULT_FORWARD_ENV });
    default:
      throw new Error(
        `backend "${config.backend.kind}" is not available yet (Phase 0 ships local-worktree and container)`,
      );
  }
}

/** Construct the tracker source named by the config (Linear only in Phase 0). */
export function buildSource(config: GhostrailConfig, ctx: BuildContext): Source {
  if (config.source.kind !== "linear") {
    throw new Error(`source "${config.source.kind}" is not available yet (Phase 0 ships linear)`);
  }
  if (config.source.project === undefined) {
    throw new Error("source.project is required for the Linear source (used as the team key)");
  }
  const requester = createFetchRequester(ctx.linearApiKey, undefined, ctx.fetchImpl ?? fetch);
  return new LinearSource(requester, {
    teamKey: config.source.project,
    eligible: config.source.eligible,
    maxItems: config.guardrails.maxItemsPerRun,
  });
}

/** A gh runner that shells out to `gh` in the repo directory. */
export function repoGhRunner(repoPath: string): GhRunner {
  return (args) => spawnCollect(["gh", ...args], { cwd: repoPath });
}

/** Assemble the loop dependencies for `ghostrail run`. */
export function buildLoopDeps(config: GhostrailConfig, ctx: BuildContext): LoopDeps {
  const backend = buildBackend(config);
  const host = new GhHost(ctx.ghRunner ?? repoGhRunner(ctx.repoPath));
  const publisher = new GitHubPublisher(backend, host, {
    baseBranch: config.factory.baseBranch,
    draft: config.output.draft,
  });
  return {
    repoPath: ctx.repoPath,
    source: buildSource(config, ctx),
    backend,
    agent: new ClaudeCodeAgent(ctx.claudeProfileDir),
    gate: new CommandGate(),
    publisher,
    lock: ctx.lock,
    events: new FileStore(join(ctx.repoPath, STORE_DIR)),
    ...(ctx.globalStore === undefined ? {} : { globalStore: ctx.globalStore }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  };
}

/** Assemble the respond dependencies + config for `ghostrail respond`. */
export function buildRespondDeps(
  config: GhostrailConfig,
  ctx: BuildContext,
): { deps: RespondDeps; config: RespondConfig } {
  const backend = buildBackend(config);
  const host = new GhHost(ctx.ghRunner ?? repoGhRunner(ctx.repoPath));
  const deps: RespondDeps = {
    repoPath: ctx.repoPath,
    host,
    backend,
    agent: new ClaudeCodeAgent(ctx.claudeProfileDir),
    watermarks: new FileWatermarkStore(join(ctx.repoPath, ".factory", "watermarks.json")),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  };
  const respondConfig: RespondConfig = {
    label: "ghostrail",
    selfLogins: ctx.selfLogins ?? [],
    agent: config.agent,
    guardrails: config.guardrails,
  };
  return { deps, config: respondConfig };
}

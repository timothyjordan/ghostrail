import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnCollect } from "../backend/proc.js";
import { canonicalRepoId, localRepoId, repoKey } from "../global/repo-id.js";
import { type GlobalEnv, GlobalStore, resolveGlobalDir } from "../global/store.js";
import { parseMergedConfig, parseTomlTable, stripUntrustedRepoKeys } from "./load.js";
import { type Result, err, ok } from "./result.js";
import type { GhostrailConfig } from "./schema.js";

/** Which configuration layer supplied an effective value. */
export type ConfigLayer = "default" | "global" | "repo" | "deployment";

/** Resolved configuration paired with per-key provenance and layer file paths. */
export interface EffectiveConfig {
  config: GhostrailConfig;
  /** Dotted TOML key -> winning layer (`"global" | "repo" | "deployment"`). */
  sources: Record<string, ConfigLayer>;
  paths: {
    global?: string;
    repo: string;
    deployment?: string;
    deploymentExists?: boolean;
  };
  /** Non-fatal warnings emitted while resolving config layers (e.g. stripped repo-committed keys). */
  warnings?: string[];
}

/**
 * True when `filePath` is equal to or nested inside `dirPath` by path component
 * (so `/tmp/foobar/ghostrail.toml` is not inside `/tmp/foo`).
 */
export function isPathInsideDir(dirPath: string, filePath: string): boolean {
  const rel = relative(resolve(dirPath), resolve(filePath));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function isConfigInsideRepo(repoPath: string, configPath: string): Promise<boolean> {
  if (isPathInsideDir(repoPath, configPath)) return true;
  const [realRepo, realConfig] = await Promise.all([
    realpath(repoPath).catch(() => resolve(repoPath)),
    realpath(configPath).catch(() => resolve(configPath)),
  ]);
  return isPathInsideDir(realRepo, realConfig);
}

/** Format a user-visible warning when untrusted host-execution keys are stripped from a repo config. */
export function formatStrippedRepoKeysWarning(
  strippedKeys: readonly string[],
  configPath: string,
  globalSettingsPath: string,
  deploymentPath: string,
): string {
  const keys = strippedKeys.join(", ");
  return `warning: ignoring repo-committed ${keys} in ${configPath}; move to ${globalSettingsPath} or ${deploymentPath}`;
}

/**
 * Canonical filesystem path for a repo's per-machine deployment config:
 * `<globalDir>/repos/<repoKey>/config.toml`.
 */
export function deploymentConfigPath(globalDir: string, repoId: string): string {
  return join(globalDir, "repos", repoKey(repoId), "config.toml");
}

/** Compute the canonical repo ID for deployment config lookup (remote URL preferred, else local path). */
export function repoIdForDeployment(repoPath: string, originUrl?: string): string {
  const remoteId = originUrl === undefined ? undefined : canonicalRepoId(originUrl);
  return remoteId ?? localRepoId(repoPath);
}

/** Read `git remote get-url origin` for `repoPath`, or undefined when unavailable. */
export async function readOriginUrl(repoPath: string): Promise<string | undefined> {
  const res = await spawnCollect(["git", "-C", repoPath, "remote", "get-url", "origin"]);
  if (res.exitCode !== 0) return undefined;
  const trimmed = res.stdout.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Read a repo's deployment config file, returning undefined when absent. */
export async function readDeploymentConfig(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Write a repo's per-machine deployment config file, creating parent directories as needed. */
export async function writeDeploymentConfig(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

export interface LayeredRepoConfig {
  parsed: Result<GhostrailConfig>;
  globalDir: string;
  globalStore: GlobalStore;
  repoToml?: string;
  globalToml?: string;
  globalPath?: string;
  deploymentToml?: string;
  deploymentPath: string;
  originUrl?: string;
  /** True when `configPath` resides inside `repoPath` (repo-committed config). */
  repoCommitted: boolean;
  /** Dotted keys stripped from a repo-committed config (e.g. `agent.binary`, `agent.extra_args`). */
  strippedRepoKeys: string[];
  /** Non-fatal warnings emitted while loading and merging config layers. */
  warnings: string[];
}

/**
 * Single shared 3-layer config loader used across `run`, `watch`, `triage`,
 * `respond`, `release`, `config --effective`, `doctor`, `board`, `status`, and
 * telemetry so every surface resolves the exact same effective config and state
 * directory.
 */
export async function loadLayeredConfigForRepo(options: {
  repoPath: string;
  configPath: string;
  env?: GlobalEnv & { HOME?: string };
  home?: string;
}): Promise<LayeredRepoConfig> {
  const env = options.env ?? {};
  const home = options.home ?? env.HOME ?? homedir();
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    home,
  );
  const globalStore = new GlobalStore(globalDir);
  const originUrl = await readOriginUrl(options.repoPath);
  const deploymentPath = deploymentConfigPath(
    globalDir,
    repoIdForDeployment(options.repoPath, originUrl),
  );
  const repoCommitted = await isConfigInsideRepo(options.repoPath, options.configPath);

  let repoToml: string;
  try {
    repoToml = await readFile(options.configPath, "utf8");
  } catch {
    return {
      parsed: err([{ path: "", message: `cannot read config file: ${options.configPath}` }]),
      globalDir,
      globalStore,
      deploymentPath,
      repoCommitted,
      strippedRepoKeys: [],
      warnings: [],
      ...(originUrl === undefined ? {} : { originUrl }),
    };
  }

  const globalToml = await globalStore.readSettings();
  let deploymentToml: string | undefined;
  try {
    deploymentToml = await readDeploymentConfig(deploymentPath);
  } catch (error) {
    return {
      parsed: err([
        {
          path: "",
          message: `cannot read deployment config ${deploymentPath}: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]),
      globalDir,
      globalStore,
      repoToml,
      deploymentPath,
      repoCommitted,
      strippedRepoKeys: [],
      warnings: [],
      ...(globalToml === undefined
        ? {}
        : { globalToml, globalPath: join(globalDir, "settings.toml") }),
      ...(originUrl === undefined ? {} : { originUrl }),
    };
  }

  let strippedRepoKeys: string[] = [];
  const parsed = parseMergedConfig(repoToml, globalToml, deploymentToml, {
    stripUntrustedRepoKeys: repoCommitted,
    onStrippedRepoKeys: (keys) => {
      strippedRepoKeys = keys;
    },
  });
  const warnings =
    strippedRepoKeys.length > 0
      ? [
          formatStrippedRepoKeysWarning(
            strippedRepoKeys,
            options.configPath,
            join(globalDir, "settings.toml"),
            deploymentPath,
          ),
        ]
      : [];
  return {
    parsed,
    globalDir,
    globalStore,
    repoToml,
    deploymentPath,
    repoCommitted,
    strippedRepoKeys,
    warnings,
    ...(globalToml === undefined
      ? {}
      : { globalToml, globalPath: join(globalDir, "settings.toml") }),
    ...(deploymentToml === undefined ? {} : { deploymentToml }),
    ...(originUrl === undefined ? {} : { originUrl }),
  };
}

function isPlainTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collect dotted leaf paths from a parsed TOML table and tag each with `layer`. */
function recordLeafSources(
  table: Record<string, unknown>,
  layer: ConfigLayer,
  out: Record<string, ConfigLayer>,
  prefix = "",
): void {
  for (const [key, value] of Object.entries(table)) {
    const dotted = prefix.length === 0 ? key : `${prefix}.${key}`;
    if (isPlainTable(value) && Object.keys(value).length > 0) {
      recordLeafSources(value, layer, out, dotted);
    } else {
      out[dotted] = layer;
    }
  }
}

export interface ResolveEffectiveOptions {
  repoToml: string;
  repoPath: string;
  /**
   * Optional repository checkout root directory. When provided, `repoPath`
   * (the config file path) is treated as repo-committed only if it resides
   * inside `repoRoot`. When omitted, `stripUntrustedRepoKeys` defaults to `true`.
   */
  repoRoot?: string;
  /** Explicit override for whether to strip untrusted repo keys (`agent.binary`, `agent.extra_args`). */
  stripUntrustedRepoKeys?: boolean;
  globalToml?: string;
  globalPath?: string;
  deploymentToml?: string;
  deploymentPath?: string;
}

/**
 * Parse and merge all config layers (`global < repo < deployment`) and record
 * which layer supplied each dotted TOML key.
 */
export function resolveEffectiveConfig(options: ResolveEffectiveOptions): Result<EffectiveConfig> {
  const shouldStrip =
    options.stripUntrustedRepoKeys ??
    (options.repoRoot !== undefined ? isPathInsideDir(options.repoRoot, options.repoPath) : true);
  let strippedKeys: string[] = [];
  const merged = parseMergedConfig(options.repoToml, options.globalToml, options.deploymentToml, {
    stripUntrustedRepoKeys: shouldStrip,
    onStrippedRepoKeys: (keys) => {
      strippedKeys = keys;
    },
  });
  if (!merged.ok) return merged;

  const sources: Record<string, ConfigLayer> = {};
  let telemetryDisabledBy: ConfigLayer | undefined;
  const checkTelemetryDisable = (table: Record<string, unknown>, layer: ConfigLayer) => {
    if (isPlainTable(table.telemetry) && table.telemetry.enabled === false) {
      telemetryDisabledBy = layer;
    }
  };
  if (options.globalToml !== undefined) {
    const g = parseTomlTable(options.globalToml, "global settings");
    if (g.ok) {
      recordLeafSources(g.value, "global", sources);
      checkTelemetryDisable(g.value, "global");
    }
  }
  const r = parseTomlTable(options.repoToml, "config");
  if (r.ok) {
    const repoTable = shouldStrip ? stripUntrustedRepoKeys(r.value).table : r.value;
    recordLeafSources(repoTable, "repo", sources);
    checkTelemetryDisable(r.value, "repo");
  }
  if (options.deploymentToml !== undefined) {
    const d = parseTomlTable(options.deploymentToml, "deployment config");
    if (d.ok) {
      recordLeafSources(d.value, "deployment", sources);
      checkTelemetryDisable(d.value, "deployment");
    }
  }
  if (telemetryDisabledBy !== undefined && merged.value.telemetry?.enabled === false) {
    sources["telemetry.enabled"] = telemetryDisabledBy;
  }

  const warnings =
    strippedKeys.length > 0
      ? [
          formatStrippedRepoKeysWarning(
            strippedKeys,
            options.repoPath,
            options.globalPath ?? "~/.config/ghostrail/settings.toml",
            options.deploymentPath ?? "~/.config/ghostrail/repos/<key>/config.toml",
          ),
        ]
      : [];

  return ok({
    config: merged.value,
    sources,
    paths: {
      repo: options.repoPath,
      ...(options.globalPath === undefined ? {} : { global: options.globalPath }),
      ...(options.deploymentPath === undefined
        ? {}
        : {
            deployment: options.deploymentPath,
            deploymentExists: options.deploymentToml !== undefined,
          }),
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}

const LAYER_RANK: Record<ConfigLayer, number> = {
  default: 0,
  global: 1,
  repo: 2,
  deployment: 3,
};

/** Resolve the winning layer for a scalar or table-valued key (checking nested `<key>.*` entries). */
function layerForKey(sources: Record<string, ConfigLayer>, key: string): ConfigLayer {
  const direct = sources[key];
  if (direct !== undefined) return direct;
  const prefix = `${key}.`;
  let best: ConfigLayer = "default";
  for (const [k, layer] of Object.entries(sources)) {
    if (k.startsWith(prefix) && LAYER_RANK[layer] > LAYER_RANK[best]) {
      best = layer;
    }
  }
  return best;
}

/** Format an effective config with layer provenance for `ghostrail config --effective`. */
export function formatEffectiveConfig(effective: EffectiveConfig): string {
  const lines: string[] = ["# Effective ghostrail configuration", "# Layers (lowest to highest):"];
  lines.push("#   1. default (built-in)");
  lines.push(`#   2. global: ${effective.paths.global ?? "(none)"}`);
  lines.push(`#   3. repo: ${effective.paths.repo}`);
  const deploymentLine =
    effective.paths.deployment === undefined
      ? "(none)"
      : effective.paths.deploymentExists === false
        ? `${effective.paths.deployment} (not present)`
        : effective.paths.deployment;
  lines.push(`#   4. deployment: ${deploymentLine}`);
  if (effective.warnings !== undefined && effective.warnings.length > 0) {
    for (const warning of effective.warnings) {
      lines.push(`# ${warning}`);
    }
  }
  lines.push("");

  const layerOf = (key: string): ConfigLayer => layerForKey(effective.sources, key);
  const fmt = (key: string, value: unknown): string =>
    `  ${key} = ${JSON.stringify(value)}  # ${layerOf(key)}`;

  const c = effective.config;
  lines.push("[factory]");
  lines.push(fmt("factory.name", c.factory.name));
  lines.push(fmt("factory.base_branch", c.factory.baseBranch));
  if (c.factory.source !== undefined) lines.push(fmt("factory.source", c.factory.source));

  lines.push("", "[source]");
  lines.push(fmt("source.kind", c.source.kind));
  if (c.source.team.length > 0) lines.push(fmt("source.team", c.source.team));
  if (c.source.project !== undefined) lines.push(fmt("source.project", c.source.project));
  if (c.source.repo !== undefined) lines.push(fmt("source.repo", c.source.repo));
  if (c.source.inProgressState !== undefined) {
    lines.push(fmt("source.in_progress_state", c.source.inProgressState));
  }
  if (c.source.resetState !== undefined) {
    lines.push(fmt("source.reset_state", c.source.resetState));
  }
  if (c.source.inProgressLabel !== undefined) {
    lines.push(fmt("source.in_progress_label", c.source.inProgressLabel));
  }
  if (c.source.humanAssignee !== undefined) {
    lines.push(fmt("source.human_assignee", c.source.humanAssignee));
  }
  lines.push(fmt("source.eligible", c.source.eligible));

  lines.push("", "[agent]");
  lines.push(fmt("agent.kind", c.agent.kind));
  lines.push(fmt("agent.prompt", c.agent.prompt));
  if (c.agent.retryPrompt !== undefined) lines.push(fmt("agent.retry_prompt", c.agent.retryPrompt));
  if (c.agent.model !== undefined) lines.push(fmt("agent.model", c.agent.model));
  if (c.agent.binary !== undefined) lines.push(fmt("agent.binary", c.agent.binary));
  if (c.agent.extraArgs !== undefined) lines.push(fmt("agent.extra_args", c.agent.extraArgs));
  lines.push(fmt("agent.allowed_tools", c.agent.allowedTools));
  if (c.agent.disallowedTools !== undefined && c.agent.disallowedTools.length > 0) {
    lines.push(fmt("agent.disallowed_tools", c.agent.disallowedTools));
  }

  lines.push("", "[backend]");
  lines.push(fmt("backend.kind", c.backend.kind));
  if (c.backend.image !== undefined) lines.push(fmt("backend.image", c.backend.image));
  lines.push(fmt("backend.managed_checkout", c.backend.managedCheckout));
  if (c.backend.forwardEnv !== undefined && c.backend.forwardEnv.length > 0) {
    lines.push(fmt("backend.forward_env", c.backend.forwardEnv));
  }
  if (c.backend.mounts !== undefined && c.backend.mounts.length > 0) {
    lines.push(fmt("backend.mounts", c.backend.mounts));
  }

  lines.push("", "[gate]");
  lines.push(fmt("gate.commands", c.gate.commands));

  lines.push("", "[guardrails]");
  lines.push(fmt("guardrails.max_items_per_run", c.guardrails.maxItemsPerRun));
  lines.push(fmt("guardrails.budget_usd_per_item", c.guardrails.budgetUsdPerItem));
  lines.push(fmt("guardrails.max_cost_usd_per_run", c.guardrails.maxCostUsdPerRun));
  lines.push(fmt("guardrails.timeout", `${Math.round(c.guardrails.timeoutMs / 1000)}s`));
  lines.push(fmt("guardrails.concurrency", c.guardrails.concurrency));

  lines.push("", "[output]");
  lines.push(fmt("output.open_pr", c.output.openPr));
  lines.push(fmt("output.draft", c.output.draft));
  if (c.output.openAsDraftThenReady !== undefined) {
    lines.push(fmt("output.open_as_draft_then_ready", c.output.openAsDraftThenReady));
  }
  lines.push(fmt("output.auto_merge", c.output.autoMerge));
  lines.push(fmt("output.branch_prefix", c.output.branchPrefix));
  lines.push(fmt("output.commit_type", c.output.commitType));
  lines.push(fmt("output.signoff", c.output.signoff ?? false));
  if (c.output.retainMergedBranchesMs !== undefined) {
    lines.push(
      fmt(
        "output.retain_merged_branches",
        `${Math.round(c.output.retainMergedBranchesMs / 1000)}s`,
      ),
    );
  }
  if (c.output.allowedPaths !== undefined && c.output.allowedPaths.length > 0) {
    lines.push(fmt("output.allowed_paths", c.output.allowedPaths));
  }
  if (c.output.forbiddenPaths !== undefined && c.output.forbiddenPaths.length > 0) {
    lines.push(fmt("output.forbidden_paths", c.output.forbiddenPaths));
  }

  if (c.respond !== undefined) {
    lines.push("", "[respond]");
    lines.push(fmt("respond.prompt", c.respond.prompt));
    lines.push(fmt("respond.ignore_authors", c.respond.ignoreAuthors));
    if (c.respond.allowedAuthors !== undefined) {
      lines.push(fmt("respond.allowed_authors", c.respond.allowedAuthors));
    }
    if (c.respond.allowedAssociations !== undefined) {
      lines.push(fmt("respond.allowed_associations", c.respond.allowedAssociations));
    }
    lines.push(fmt("respond.ack", c.respond.ack ?? false));
  }

  if (c.triage !== undefined) {
    lines.push("", "[triage]");
    lines.push(fmt("triage.prompt", c.triage.prompt));
    lines.push(fmt("triage.eligible", c.triage.eligible));
  }

  if (c.review !== undefined) {
    lines.push("", "[review]");
    lines.push(fmt("review.wait_for_ci", c.review.waitForCi));
    lines.push(fmt("review.reviewers", c.review.reviewers));
    lines.push(fmt("review.max_fix_attempts", c.review.maxFixAttempts));
    lines.push(fmt("review.open_as_draft_until_green", c.review.openAsDraftUntilGreen));
    if (c.review.notifyAssignee !== undefined) {
      lines.push(fmt("review.notify_assignee", c.review.notifyAssignee));
    }
  }

  if (c.retention !== undefined) {
    lines.push("", "[retention]");
    lines.push(fmt("retention.enabled", c.retention.enabled));
    if (c.retention.retainRunsMs !== undefined) {
      lines.push(fmt("retention.runs", `${Math.round(c.retention.retainRunsMs / 1000)}s`));
    }
    if (c.retention.retainEventsMs !== undefined) {
      lines.push(fmt("retention.events", `${Math.round(c.retention.retainEventsMs / 1000)}s`));
    }
    if (c.retention.retainArtifactsMs !== undefined) {
      lines.push(
        fmt("retention.artifacts", `${Math.round(c.retention.retainArtifactsMs / 1000)}s`),
      );
    }
    if (c.retention.maxArtifactBytes !== undefined) {
      lines.push(fmt("retention.max_artifact_bytes", c.retention.maxArtifactBytes));
    }
  }

  if (c.telemetry !== undefined) {
    lines.push("", "[telemetry]");
    lines.push(fmt("telemetry.enabled", c.telemetry.enabled));
  }

  return lines.join("\n");
}

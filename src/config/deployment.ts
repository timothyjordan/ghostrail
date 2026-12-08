import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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

  let repoToml: string;
  try {
    repoToml = await readFile(options.configPath, "utf8");
  } catch {
    return {
      parsed: err([{ path: "", message: `cannot read config file: ${options.configPath}` }]),
      globalDir,
      globalStore,
      deploymentPath,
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
      ...(globalToml === undefined
        ? {}
        : { globalToml, globalPath: join(globalDir, "settings.toml") }),
      ...(originUrl === undefined ? {} : { originUrl }),
    };
  }

  const parsed = parseMergedConfig(repoToml, globalToml, deploymentToml);
  return {
    parsed,
    globalDir,
    globalStore,
    repoToml,
    deploymentPath,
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
  const merged = parseMergedConfig(options.repoToml, options.globalToml, options.deploymentToml);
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
    recordLeafSources(stripUntrustedRepoKeys(r.value), "repo", sources);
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
  lines.push(fmt("source.eligible", c.source.eligible));

  lines.push("", "[agent]");
  lines.push(fmt("agent.kind", c.agent.kind));
  lines.push(fmt("agent.prompt", c.agent.prompt));
  if (c.agent.retryPrompt !== undefined) lines.push(fmt("agent.retry_prompt", c.agent.retryPrompt));
  if (c.agent.model !== undefined) lines.push(fmt("agent.model", c.agent.model));
  if (c.agent.binary !== undefined) lines.push(fmt("agent.binary", c.agent.binary));
  if (c.agent.extraArgs !== undefined) lines.push(fmt("agent.extra_args", c.agent.extraArgs));
  lines.push(fmt("agent.allowed_tools", c.agent.allowedTools));

  lines.push("", "[backend]");
  lines.push(fmt("backend.kind", c.backend.kind));
  if (c.backend.image !== undefined) lines.push(fmt("backend.image", c.backend.image));
  lines.push(fmt("backend.managed_checkout", c.backend.managedCheckout));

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
  lines.push(fmt("output.auto_merge", c.output.autoMerge));
  lines.push(fmt("output.branch_prefix", c.output.branchPrefix));
  lines.push(fmt("output.commit_type", c.output.commitType));
  if (c.output.retainMergedBranchesMs !== undefined) {
    lines.push(
      fmt(
        "output.retain_merged_branches",
        `${Math.round(c.output.retainMergedBranchesMs / 1000)}s`,
      ),
    );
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

  if (c.telemetry !== undefined) {
    lines.push("", "[telemetry]");
    lines.push(fmt("telemetry.enabled", c.telemetry.enabled));
  }

  return lines.join("\n");
}

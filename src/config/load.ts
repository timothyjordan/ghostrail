import { isAbsolute, posix } from "node:path";
import { TomlError, parse as parseToml } from "smol-toml";
import { isSafeArtifactName } from "../global/store.js";
import { validateGlobPattern } from "../publish/path-guard.js";
import { parseDuration } from "./duration.js";
import { type ConfigError, type Result, err, ok } from "./result.js";
import {
  AGENT_KINDS,
  type AgentConfig,
  type AgentKind,
  BACKEND_KINDS,
  type BackendConfig,
  type BackendKind,
  type BackendMount,
  type BudgetUsd,
  DEFAULT_ALLOWED_TOOLS,
  DEFAULT_BACKEND_KIND,
  DEFAULT_BASE_BRANCH,
  DEFAULT_BRANCH_PREFIX,
  DEFAULT_COMMIT_TYPE,
  DEFAULT_GUARDRAILS,
  DEFAULT_LEARN_BRANCH_PREFIX,
  DEFAULT_LEARN_EVERY_MS,
  DEFAULT_LEARN_LOOKBACK_DAYS,
  DEFAULT_LEARN_MAX_ITEMS,
  DEFAULT_MANAGED_CHECKOUT,
  DEFAULT_MAX_ARTIFACT_BYTES,
  DEFAULT_MAX_FAILURES,
  DEFAULT_MAX_TRANSIENT_FAILURES,
  DEFAULT_RESPOND_EVERY_MS,
  DEFAULT_RETENTION,
  DEFAULT_RETENTION_MS,
  DEFAULT_RETRY_BACKOFF_CAP_MS,
  DEFAULT_RETRY_BACKOFF_MS,
  DEFAULT_REVIEW_GATE,
  DEFAULT_TRIAGE_EVERY_MS,
  type EligibleFilter,
  type FactoryConfig,
  type GateConfig,
  type GhostrailConfig,
  type Guardrails,
  type LearnConfig,
  type OutputConfig,
  type ReleaseConfig,
  type RespondConfigSection,
  type RetentionConfig,
  type ReviewGateConfig,
  SOURCE_KINDS,
  type SourceConfig,
  type SourceKind,
  type TelemetryProjectConfig,
  type TriageConfig,
} from "./schema.js";

/**
 * True when `value` is a non-empty relative path with no NUL bytes, no leading
 * `/` or `\`, and no `..` path segments.
 */
export function isSafeRelativePromptPath(value: string): boolean {
  if (value.length === 0) return false;
  if (value.includes("\0")) return false;
  if (isAbsolute(value) || value.startsWith("/") || value.startsWith("\\")) return false;
  if (value.split(/[\\/]/).includes("..")) return false;
  return true;
}

/** True for a plain object (a TOML table), excluding arrays and null. */
function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function join(base: string, key: string): string {
  return base === "" ? key : `${base}.${key}`;
}

/** Accumulates validation errors while walking the parsed config tree. */
class Ctx {
  readonly errors: ConfigError[] = [];

  add(path: string, message: string): void {
    this.errors.push({ path, message });
  }

  /** Read a required non-empty string; records an error and returns undefined if absent/wrong. */
  requiredString(table: Record<string, unknown>, key: string, path: string): string | undefined {
    const value = table[key];
    if (value === undefined) {
      this.add(join(path, key), "is required");
      return undefined;
    }
    if (typeof value !== "string" || value.length === 0) {
      this.add(join(path, key), "must be a non-empty string");
      return undefined;
    }
    return value;
  }

  optionalString(table: Record<string, unknown>, key: string, path: string): string | undefined {
    const value = table[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length === 0) {
      this.add(join(path, key), "must be a non-empty string");
      return undefined;
    }
    return value;
  }

  optionalBool(
    table: Record<string, unknown>,
    key: string,
    path: string,
    fallback: boolean,
  ): boolean {
    const value = table[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") {
      this.add(join(path, key), "must be a boolean");
      return fallback;
    }
    return value;
  }

  /** Read a positive, finite number; records an error and returns the fallback otherwise. */
  positiveNumber(
    table: Record<string, unknown>,
    key: string,
    path: string,
    fallback: number,
  ): number {
    const value = table[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      this.add(join(path, key), "must be a number greater than 0");
      return fallback;
    }
    return value;
  }

  /** Read a positive integer; records an error and returns the fallback otherwise. */
  positiveInteger(
    table: Record<string, unknown>,
    key: string,
    path: string,
    fallback: number,
  ): number {
    const value = table[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      this.add(join(path, key), "must be a positive integer");
      return fallback;
    }
    return value;
  }

  /**
   * Read a positive, finite number, or the literal `"unlimited"`; records an
   * error and returns the fallback otherwise.
   */
  positiveNumberOrUnlimited(
    table: Record<string, unknown>,
    key: string,
    path: string,
    fallback: BudgetUsd,
  ): BudgetUsd {
    const value = table[key];
    if (value === undefined) return fallback;
    if (value === "unlimited") return "unlimited";
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      this.add(join(path, key), 'must be a number greater than 0, or "unlimited"');
      return fallback;
    }
    return value;
  }

  /** Read a duration string (e.g. "30m") as milliseconds; records an error otherwise. */
  durationMs(
    table: Record<string, unknown>,
    key: string,
    path: string,
    fallbackMs: number,
  ): number {
    const value = table[key];
    if (value === undefined) return fallbackMs;
    if (typeof value !== "string") {
      this.add(join(path, key), 'must be a duration string like "30m", "2h", or "90s"');
      return fallbackMs;
    }
    const ms = parseDuration(value);
    if (ms === null) {
      this.add(join(path, key), `is not a valid duration: ${JSON.stringify(value)}`);
      return fallbackMs;
    }
    return ms;
  }

  /** Read an array of non-empty strings; records an error and returns undefined otherwise. */
  stringArray(table: Record<string, unknown>, key: string, path: string): string[] | undefined {
    const value = table[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v.length === 0)) {
      this.add(join(path, key), "must be an array of non-empty strings");
      return undefined;
    }
    return value as string[];
  }
}

function validateFactory(ctx: Ctx, root: Record<string, unknown>): FactoryConfig {
  const table = root.factory;
  if (!isTable(table)) {
    ctx.add("factory", "is required");
    return { name: "", baseBranch: DEFAULT_BASE_BRANCH };
  }
  const name = ctx.requiredString(table, "name", "factory") ?? "";
  let baseBranch = ctx.optionalString(table, "base_branch", "factory") ?? DEFAULT_BASE_BRANCH;
  if (baseBranch.startsWith("-")) {
    ctx.add("factory.base_branch", 'must not start with "-"');
    baseBranch = DEFAULT_BASE_BRANCH;
  }
  let source = ctx.optionalString(table, "source", "factory");
  if (source?.startsWith("-")) {
    ctx.add("factory.source", 'must not start with "-"');
    source = undefined;
  }
  return source === undefined ? { name, baseBranch } : { name, baseBranch, source };
}

function validateEligible(
  ctx: Ctx,
  source: Record<string, unknown>,
  sectionPath = "source",
): EligibleFilter {
  const raw = source.eligible;
  const eligiblePath = `${sectionPath}.eligible`;
  if (raw === undefined) return { labels: [] };
  if (!isTable(raw)) {
    ctx.add(eligiblePath, "must be a table");
    return { labels: [] };
  }
  const state = ctx.optionalString(raw, "state", eligiblePath);
  // "unassigned" | "me" | a user email/id; omitted means assignee is not filtered.
  const assignee = ctx.optionalString(raw, "assignee", eligiblePath);

  let labels: string[] = [];
  const label = raw.label;
  if (typeof label === "string" && label.length > 0) {
    labels = [label];
  } else if (Array.isArray(label) && label.every((l) => typeof l === "string" && l.length > 0)) {
    labels = label as string[];
  } else if (label !== undefined) {
    ctx.add(`${eligiblePath}.label`, "must be a non-empty string or an array of non-empty strings");
  }

  let excludeLabels: string[] | undefined;
  const excludeRaw = raw.exclude_labels;
  if (typeof excludeRaw === "string" && excludeRaw.length > 0) {
    excludeLabels = [excludeRaw];
  } else if (
    Array.isArray(excludeRaw) &&
    excludeRaw.every((l) => typeof l === "string" && l.length > 0)
  ) {
    excludeLabels = excludeRaw as string[];
  } else if (excludeRaw !== undefined) {
    ctx.add(
      `${eligiblePath}.exclude_labels`,
      "must be a non-empty string or an array of non-empty strings",
    );
  }

  return {
    labels,
    ...(excludeLabels === undefined ? {} : { excludeLabels }),
    ...(state === undefined ? {} : { state }),
    ...(assignee === undefined ? {} : { assignee }),
  };
}

function validateSource(ctx: Ctx, root: Record<string, unknown>): SourceConfig {
  const table = root.source;
  if (!isTable(table)) {
    ctx.add("source", "is required");
    return { kind: "linear", team: "", eligible: { labels: [] } };
  }
  const kindRaw = ctx.requiredString(table, "kind", "source");
  let kind: SourceKind = "linear";
  if (kindRaw !== undefined) {
    if ((SOURCE_KINDS as readonly string[]).includes(kindRaw)) {
      kind = kindRaw as SourceKind;
    } else {
      ctx.add("source.kind", `must be one of ${SOURCE_KINDS.join(", ")}`);
    }
  }
  // `team` is a Linear concept (its team key). Other source kinds scope
  // differently (GitHub Issues by owner/repo), so only require it for Linear.
  const team =
    (kind === "linear"
      ? ctx.requiredString(table, "team", "source")
      : ctx.optionalString(table, "team", "source")) ?? "";
  const project = ctx.optionalString(table, "project", "source");
  const repo = ctx.optionalString(table, "repo", "source");
  const inProgressState = ctx.optionalString(table, "in_progress_state", "source");
  const resetState = ctx.optionalString(table, "reset_state", "source");
  const inProgressLabel = ctx.optionalString(table, "in_progress_label", "source");
  const humanAssignee = ctx.optionalString(table, "human_assignee", "source");
  const eligible = validateEligible(ctx, table);
  return {
    kind,
    team,
    eligible,
    ...(project === undefined ? {} : { project }),
    ...(repo === undefined ? {} : { repo }),
    ...(inProgressState === undefined ? {} : { inProgressState }),
    ...(resetState === undefined ? {} : { resetState }),
    ...(inProgressLabel === undefined ? {} : { inProgressLabel }),
    ...(humanAssignee === undefined ? {} : { humanAssignee }),
  };
}

function validateAgent(ctx: Ctx, root: Record<string, unknown>): AgentConfig {
  const table = root.agent;
  if (!isTable(table)) {
    ctx.add("agent", "is required");
    return { kind: "claude-code", prompt: "", allowedTools: [...DEFAULT_ALLOWED_TOOLS] };
  }
  const kindRaw = ctx.requiredString(table, "kind", "agent");
  let kind: AgentKind = "claude-code";
  if (kindRaw !== undefined) {
    if ((AGENT_KINDS as readonly string[]).includes(kindRaw)) {
      kind = kindRaw as AgentKind;
    } else {
      ctx.add("agent.kind", `expected one of ${AGENT_KINDS.join(", ")}`);
    }
  }
  let prompt = ctx.requiredString(table, "prompt", "agent") ?? "";
  if (prompt.length > 0 && !isSafeRelativePromptPath(prompt)) {
    ctx.add("agent.prompt", 'must be a relative path without ".." segments or NUL bytes');
    prompt = "";
  }
  let retryPrompt = ctx.optionalString(table, "retry_prompt", "agent");
  if (retryPrompt !== undefined && !isSafeRelativePromptPath(retryPrompt)) {
    ctx.add("agent.retry_prompt", 'must be a relative path without ".." segments or NUL bytes');
    retryPrompt = undefined;
  }
  const allowedTools = ctx.stringArray(table, "allowed_tools", "agent") ?? [
    ...DEFAULT_ALLOWED_TOOLS,
  ];
  const disallowedTools = ctx.stringArray(table, "disallowed_tools", "agent");
  const model = ctx.optionalString(table, "model", "agent");
  let binary = ctx.optionalString(table, "binary", "agent");
  if (binary?.includes("\0")) {
    ctx.add("agent.binary", "must not contain NUL bytes");
    binary = undefined;
  }
  let extraArgs: string[] | undefined;
  const rawExtraArgs = table.extra_args;
  if (rawExtraArgs !== undefined) {
    if (Array.isArray(rawExtraArgs) && rawExtraArgs.every((v) => typeof v === "string")) {
      extraArgs = rawExtraArgs as string[];
    } else {
      ctx.add("agent.extra_args", "must be an array of strings");
    }
  }
  return {
    kind,
    prompt,
    ...(retryPrompt === undefined ? {} : { retryPrompt }),
    allowedTools,
    ...(disallowedTools === undefined ? {} : { disallowedTools }),
    ...(model === undefined ? {} : { model }),
    ...(binary === undefined ? {} : { binary }),
    ...(extraArgs === undefined ? {} : { extraArgs }),
  };
}

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Reserved or unsafe container mount target prefixes. */
const UNSAFE_CONTAINER_MOUNT_PREFIXES: readonly string[] = [
  "/work",
  "/workspace",
  "/ghostrail-profile",
  "/tmp",
  "/proc",
  "/sys",
  "/dev",
];

/** True when `name` is a valid POSIX environment variable name (never `KEY=VALUE`). */
export function isValidEnvVarName(name: string): boolean {
  return ENV_VAR_NAME_RE.test(name);
}

/**
 * Env var names reserved for the container/host Docker runtime (`HOME`, `PATH`,
 * `DOCKER_*`). Forwarding these would either inline secret values into `docker`
 * argv or overwrite container runtime paths.
 */
export function isReservedContainerEnvName(name: string): boolean {
  return name === "HOME" || name === "PATH" || name.startsWith("DOCKER_");
}

/** True when `host` is a safe absolute (or `~/...`) host mount path with no traversal or docker-flag separators. */
export function isSafeMountHostPath(host: string): boolean {
  if (host.length === 0) return false;
  if (/[\0:,\r\n]/.test(host)) return false;
  if (!host.startsWith("/") && !host.startsWith("~/")) return false;
  if (host.split(/[\\/]/).includes("..")) return false;
  return true;
}

/** True when `container` is a safe absolute POSIX container target path outside reserved work/system trees. */
export function isSafeMountContainerPath(container: string): boolean {
  if (container.length === 0) return false;
  if (/[\0:,\r\n\\]/.test(container)) return false;
  if (!container.startsWith("/")) return false;
  if (container.split("/").includes("..")) return false;
  const normalized = posix.normalize(container).replace(/\/+$/, "") || "/";
  if (normalized === "/") return false;
  for (const prefix of UNSAFE_CONTAINER_MOUNT_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return false;
  }
  return true;
}

function validateMountEntry(ctx: Ctx, entry: unknown, path: string): BackendMount | undefined {
  if (typeof entry === "string") {
    if (/[\0\r\n]/.test(entry)) {
      ctx.add(path, "must not contain NUL bytes or newlines");
      return undefined;
    }
    const parts = entry.split(":");
    if (parts.length !== 2 && parts.length !== 3) {
      ctx.add(path, 'must be "<host>:<container>[:ro|:rw]"');
      return undefined;
    }
    const [host, container, mode] = parts as [string, string, string | undefined];
    let readonly = true;
    if (mode !== undefined) {
      if (mode === "ro") readonly = true;
      else if (mode === "rw") readonly = false;
      else {
        ctx.add(path, `mount mode must be "ro" or "rw", got ${JSON.stringify(mode)}`);
        return undefined;
      }
    }
    let valid = true;
    if (!isSafeMountHostPath(host)) {
      ctx.add(path, 'host path must be an absolute (or "~/...") path without "..", ":", or ","');
      valid = false;
    }
    if (!isSafeMountContainerPath(container)) {
      ctx.add(
        path,
        'container path must be an absolute path without "..", ":", or "," and outside reserved targets (/work, /workspace, /ghostrail-profile, /tmp, /proc, /sys, /dev)',
      );
      valid = false;
    }
    return valid ? { host, container, readonly } : undefined;
  }

  if (isTable(entry)) {
    const host = ctx.requiredString(entry, "host", path);
    const container = ctx.requiredString(entry, "container", path);
    const readonly = ctx.optionalBool(entry, "readonly", path, true);
    let valid = host !== undefined && container !== undefined;
    if (host !== undefined && !isSafeMountHostPath(host)) {
      ctx.add(
        join(path, "host"),
        'must be an absolute (or "~/...") path without "..", ":", or ","',
      );
      valid = false;
    }
    if (container !== undefined && !isSafeMountContainerPath(container)) {
      ctx.add(
        join(path, "container"),
        'must be an absolute path without "..", ":", or "," and outside reserved targets (/work, /workspace, /ghostrail-profile, /tmp, /proc, /sys, /dev)',
      );
      valid = false;
    }
    return valid && host !== undefined && container !== undefined
      ? { host, container, readonly }
      : undefined;
  }

  ctx.add(
    path,
    'must be a mount spec string "<host>:<container>[:ro]" or table { host, container, readonly }',
  );
  return undefined;
}

function validateBackend(ctx: Ctx, root: Record<string, unknown>): BackendConfig {
  const table = root.backend;
  if (table === undefined) {
    return { kind: DEFAULT_BACKEND_KIND, managedCheckout: DEFAULT_MANAGED_CHECKOUT };
  }
  if (!isTable(table)) {
    ctx.add("backend", "must be a table");
    return { kind: DEFAULT_BACKEND_KIND, managedCheckout: DEFAULT_MANAGED_CHECKOUT };
  }
  let kind: BackendKind = DEFAULT_BACKEND_KIND;
  const kindRaw = table.kind;
  if (kindRaw !== undefined) {
    if (typeof kindRaw === "string" && (BACKEND_KINDS as readonly string[]).includes(kindRaw)) {
      kind = kindRaw as BackendKind;
    } else {
      ctx.add("backend.kind", `must be one of ${BACKEND_KINDS.join(", ")}`);
    }
  }
  const managedCheckout = ctx.optionalBool(
    table,
    "managed_checkout",
    "backend",
    DEFAULT_MANAGED_CHECKOUT,
  );
  const image = ctx.optionalString(table, "image", "backend");

  let forwardEnv: string[] | undefined;
  const rawForwardEnv = table.forward_env;
  if (rawForwardEnv !== undefined) {
    if (!Array.isArray(rawForwardEnv)) {
      ctx.add("backend.forward_env", "must be an array of environment variable names");
    } else {
      const valid: string[] = [];
      for (let i = 0; i < rawForwardEnv.length; i++) {
        const entry = rawForwardEnv[i];
        if (typeof entry !== "string" || !isValidEnvVarName(entry)) {
          ctx.add(
            `backend.forward_env[${i}]`,
            "must be a valid environment variable name (names only, never KEY=VALUE)",
          );
        } else if (isReservedContainerEnvName(entry)) {
          ctx.add(
            `backend.forward_env[${i}]`,
            "reserved container/Docker env var name (HOME, PATH, and DOCKER_* cannot be forwarded)",
          );
        } else if (!valid.includes(entry)) {
          valid.push(entry);
        }
      }
      forwardEnv = valid;
    }
  }

  let mounts: BackendMount[] | undefined;
  const rawMounts = table.mounts;
  if (rawMounts !== undefined) {
    if (!Array.isArray(rawMounts)) {
      ctx.add("backend.mounts", "must be an array of mount specifications");
    } else {
      const valid: BackendMount[] = [];
      for (let i = 0; i < rawMounts.length; i++) {
        const parsed = validateMountEntry(ctx, rawMounts[i], `backend.mounts[${i}]`);
        if (parsed !== undefined) valid.push(parsed);
      }
      mounts = valid;
    }
  }

  return {
    kind,
    managedCheckout,
    ...(image === undefined ? {} : { image }),
    ...(forwardEnv === undefined ? {} : { forwardEnv }),
    ...(mounts === undefined ? {} : { mounts }),
  };
}

function validateGate(ctx: Ctx, root: Record<string, unknown>): GateConfig {
  const table = root.gate;
  if (table === undefined) return { commands: [] };
  if (!isTable(table)) {
    ctx.add("gate", "must be a table");
    return { commands: [] };
  }
  const commands = ctx.stringArray(table, "commands", "gate") ?? [];
  return { commands };
}

function validateGuardrails(ctx: Ctx, root: Record<string, unknown>): Guardrails {
  const table = root.guardrails;
  if (table === undefined) return { ...DEFAULT_GUARDRAILS };
  if (!isTable(table)) {
    ctx.add("guardrails", "must be a table");
    return { ...DEFAULT_GUARDRAILS };
  }
  return {
    maxItemsPerRun: ctx.positiveNumber(
      table,
      "max_items_per_run",
      "guardrails",
      DEFAULT_GUARDRAILS.maxItemsPerRun,
    ),
    budgetUsdPerItem: ctx.positiveNumberOrUnlimited(
      table,
      "budget_usd_per_item",
      "guardrails",
      DEFAULT_GUARDRAILS.budgetUsdPerItem,
    ),
    timeoutMs: ctx.durationMs(table, "timeout", "guardrails", DEFAULT_GUARDRAILS.timeoutMs),
    maxCostUsdPerRun: ctx.positiveNumberOrUnlimited(
      table,
      "max_cost_usd_per_run",
      "guardrails",
      DEFAULT_GUARDRAILS.maxCostUsdPerRun,
    ),
    claimTtlMs: ctx.durationMs(table, "claim_ttl", "guardrails", DEFAULT_GUARDRAILS.claimTtlMs),
    concurrency: ctx.positiveNumber(
      table,
      "concurrency",
      "guardrails",
      DEFAULT_GUARDRAILS.concurrency,
    ),
    maxFailures: ctx.positiveNumber(table, "max_failures", "guardrails", DEFAULT_MAX_FAILURES),
    maxTransientFailures: ctx.positiveNumber(
      table,
      "max_transient_failures",
      "guardrails",
      DEFAULT_MAX_TRANSIENT_FAILURES,
    ),
    retryBackoffMs: ctx.durationMs(table, "retry_backoff", "guardrails", DEFAULT_RETRY_BACKOFF_MS),
    retryBackoffCapMs: ctx.durationMs(
      table,
      "retry_backoff_cap",
      "guardrails",
      DEFAULT_RETRY_BACKOFF_CAP_MS,
    ),
  };
}

/** Parse a non-negative retention duration supporting `s`, `m`, `h`, and `d` (including `0`). */
function parseRetentionDuration(raw: string): number | null {
  const match = raw.trim().match(/^(\d+)(s|m|h|d)$/);
  if (match === null) return null;
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const unit = match[2];
  const multiplier =
    unit === "s" ? 1_000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  const ms = value * multiplier;
  return Number.isSafeInteger(ms) ? ms : null;
}

function validateOutput(ctx: Ctx, root: Record<string, unknown>): OutputConfig {
  const table = root.output;
  const defaults: OutputConfig = {
    openPr: true,
    draft: false,
    autoMerge: false,
    branchPrefix: DEFAULT_BRANCH_PREFIX,
    commitType: DEFAULT_COMMIT_TYPE,
    signoff: false,
  };
  if (table === undefined) return defaults;
  if (!isTable(table)) {
    ctx.add("output", "must be a table");
    return defaults;
  }
  const retainRaw = ctx.optionalString(table, "retain_merged_branches", "output");
  let retainMergedBranchesMs: number | undefined;
  if (retainRaw !== undefined) {
    const parsed = parseRetentionDuration(retainRaw);
    if (parsed === null) {
      ctx.add("output.retain_merged_branches", 'expected a duration like "0h", "24h", or "7d"');
    } else {
      retainMergedBranchesMs = parsed;
    }
  }
  const allowedPaths = ctx.stringArray(table, "allowed_paths", "output");
  if (allowedPaths !== undefined) {
    for (let i = 0; i < allowedPaths.length; i++) {
      const error = validateGlobPattern(allowedPaths[i] as string);
      if (error !== undefined) ctx.add(`output.allowed_paths[${i}]`, error);
    }
  }
  const forbiddenPaths = ctx.stringArray(table, "forbidden_paths", "output");
  if (forbiddenPaths !== undefined) {
    for (let i = 0; i < forbiddenPaths.length; i++) {
      const error = validateGlobPattern(forbiddenPaths[i] as string);
      if (error !== undefined) ctx.add(`output.forbidden_paths[${i}]`, error);
    }
  }
  const draft = ctx.optionalBool(table, "draft", "output", false);
  const openAsDraftThenReady =
    table.open_as_draft_then_ready === undefined
      ? undefined
      : ctx.optionalBool(table, "open_as_draft_then_ready", "output", false);
  if (draft && openAsDraftThenReady === true) {
    ctx.add("output.open_as_draft_then_ready", "cannot be true when output.draft is also true");
  }
  return {
    openPr: ctx.optionalBool(table, "open_pr", "output", true),
    draft,
    ...(openAsDraftThenReady === undefined ? {} : { openAsDraftThenReady }),
    autoMerge: ctx.optionalBool(table, "auto_merge", "output", false),
    branchPrefix: ctx.optionalString(table, "branch_prefix", "output") ?? DEFAULT_BRANCH_PREFIX,
    commitType: ctx.optionalString(table, "commit_type", "output") ?? DEFAULT_COMMIT_TYPE,
    signoff: ctx.optionalBool(table, "signoff", "output", false),
    ...(retainMergedBranchesMs === undefined ? {} : { retainMergedBranchesMs }),
    ...(allowedPaths === undefined ? {} : { allowedPaths }),
    ...(forbiddenPaths === undefined ? {} : { forbiddenPaths }),
  };
}

function validateArtifacts(ctx: Ctx, root: Record<string, unknown>): string[] {
  const raw = ctx.stringArray(root, "artifacts", "");
  if (raw === undefined) return [];
  const valid: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (entry === undefined || !isSafeArtifactName(entry)) {
      ctx.add(
        `artifacts[${i}]`,
        'must be a safe single-segment filename without path separators, NUL bytes, or ".."',
      );
    } else {
      valid.push(entry);
    }
  }
  return valid;
}

/**
 * Parse and validate a `ghostrail.toml` document into a normalized config.
 *
 * On success the returned config has every optional field filled with its
 * default. On failure every problem found is reported (parsing does not stop at
 * the first error), each addressed by a dotted path such as `backend.kind`.
 * A TOML syntax error is reported as a single error at the root path `""`.
 */
export function parseConfig(toml: string): Result<GhostrailConfig> {
  let root: unknown;
  try {
    root = parseToml(toml);
  } catch (error) {
    const message = error instanceof TomlError ? error.message : String(error);
    return err([{ path: "", message: `invalid TOML: ${message}` }]);
  }
  if (!isTable(root)) {
    return err([{ path: "", message: "config must be a TOML table" }]);
  }
  return validateConfigObject(root);
}

/** Validate an already-parsed config object (used after merging global settings). */
export function validateConfigObject(root: Record<string, unknown>): Result<GhostrailConfig> {
  const ctx = new Ctx();
  const config: GhostrailConfig = {
    factory: validateFactory(ctx, root),
    source: validateSource(ctx, root),
    agent: validateAgent(ctx, root),
    backend: validateBackend(ctx, root),
    gate: validateGate(ctx, root),
    guardrails: validateGuardrails(ctx, root),
    output: validateOutput(ctx, root),
    artifacts: validateArtifacts(ctx, root),
  };
  const respond = validateRespond(ctx, root);
  if (respond !== undefined) config.respond = respond;
  const triage = validateTriage(ctx, root);
  if (triage !== undefined) config.triage = triage;
  const learn = validateLearn(ctx, root);
  if (learn !== undefined) config.learn = learn;
  const release = validateRelease(ctx, root);
  if (release !== undefined) config.release = release;
  const review = validateReview(ctx, root);
  if (review !== undefined) config.review = review;
  const telemetry = validateTelemetry(ctx, root);
  if (telemetry !== undefined) config.telemetry = telemetry;
  const retention = validateRetention(ctx, root);
  if (retention !== undefined) config.retention = retention;
  return ctx.errors.length > 0 ? err(ctx.errors) : ok(config);
}

/**
 * A stage's `every`: how often `watch` runs it. A duration string, or the
 * literal `"off"` to leave the stage out of the watch loop entirely (the
 * command still works by hand). Undefined means off.
 */
function validateEvery(
  ctx: Ctx,
  table: Record<string, unknown>,
  path: string,
  fallbackMs: number,
): number | undefined {
  if (table.every === "off") return undefined;
  return ctx.durationMs(table, "every", path, fallbackMs);
}

/** Validate the optional `[respond]` block; undefined when absent. */
function validateRespond(
  ctx: Ctx,
  root: Record<string, unknown>,
): RespondConfigSection | undefined {
  const table = root.respond;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("respond", "must be a table");
    return undefined;
  }
  let prompt = ctx.requiredString(table, "prompt", "respond") ?? "";
  if (prompt.length > 0 && !isSafeRelativePromptPath(prompt)) {
    ctx.add("respond.prompt", 'must be a relative path without ".." segments or NUL bytes');
    prompt = "";
  }
  const ignoreAuthors = ctx.stringArray(table, "ignore_authors", "respond") ?? [];
  const allowedAuthors = ctx.stringArray(table, "allowed_authors", "respond");
  const allowedAssociations = ctx.stringArray(table, "allowed_associations", "respond");
  const everyMs = validateEvery(ctx, table, "respond", DEFAULT_RESPOND_EVERY_MS);
  const ack =
    table.ack === undefined ? undefined : ctx.optionalBool(table, "ack", "respond", false);
  return {
    prompt,
    ignoreAuthors,
    ...(allowedAuthors === undefined ? {} : { allowedAuthors }),
    ...(allowedAssociations === undefined ? {} : { allowedAssociations }),
    ...(everyMs === undefined ? {} : { everyMs }),
    ...(ack === undefined ? {} : { ack }),
  };
}

/** Validate the optional `[triage]` block; undefined when absent. */
function validateTriage(ctx: Ctx, root: Record<string, unknown>): TriageConfig | undefined {
  const table = root.triage;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("triage", "must be a table");
    return undefined;
  }
  let prompt = ctx.requiredString(table, "prompt", "triage") ?? "";
  if (prompt.length > 0 && !isSafeRelativePromptPath(prompt)) {
    ctx.add("triage.prompt", 'must be a relative path without ".." segments or NUL bytes');
    prompt = "";
  }
  const eligible = validateEligible(ctx, table, "triage");
  const everyMs = validateEvery(ctx, table, "triage", DEFAULT_TRIAGE_EVERY_MS);
  return everyMs === undefined ? { prompt, eligible } : { prompt, eligible, everyMs };
}

/** True when `value` is a safe git branch prefix (e.g. `"learn"` or `"improve"`). */
function isSafeBranchPrefix(value: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)) return false;
  if (value.includes("..") || value.includes("//")) return false;
  if (value.endsWith("/") || value.endsWith(".")) return false;
  const segments = value.split("/");
  if (segments.some((seg) => seg.length === 0 || seg.startsWith(".") || seg.endsWith(".lock"))) {
    return false;
  }
  return true;
}

/** Validate a repo-relative glob pattern for `[learn]` (valid glob, no `..` traversal). */
function validateLearnPathPattern(pattern: string): string | undefined {
  if (pattern.split(/[\\/]/).includes("..")) {
    return 'must not contain ".." path segments';
  }
  return validateGlobPattern(pattern);
}

/** Validate the optional `[learn]` block; undefined when absent. */
function validateLearn(ctx: Ctx, root: Record<string, unknown>): LearnConfig | undefined {
  const table = root.learn;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("learn", "must be a table");
    return undefined;
  }
  let prompt = ctx.requiredString(table, "prompt", "learn") ?? "";
  if (prompt.length > 0 && !isSafeRelativePromptPath(prompt)) {
    ctx.add("learn.prompt", 'must be a relative path without ".." segments or NUL bytes');
    prompt = "";
  }

  let targets: string[] = [];
  if (table.targets === undefined) {
    ctx.add("learn.targets", "is required");
  } else {
    const parsedTargets = ctx.stringArray(table, "targets", "learn");
    if (parsedTargets !== undefined) {
      if (parsedTargets.length === 0) {
        ctx.add("learn.targets", "must contain at least one target path or glob pattern");
      } else {
        for (let i = 0; i < parsedTargets.length; i++) {
          const error = validateLearnPathPattern(parsedTargets[i] as string);
          if (error !== undefined) ctx.add(`learn.targets[${i}]`, error);
        }
        targets = parsedTargets;
      }
    }
  }

  const includePaths = ctx.stringArray(table, "include_paths", "learn");
  if (includePaths !== undefined) {
    for (let i = 0; i < includePaths.length; i++) {
      const error = validateLearnPathPattern(includePaths[i] as string);
      if (error !== undefined) ctx.add(`learn.include_paths[${i}]`, error);
    }
  }

  const excludePaths = ctx.stringArray(table, "exclude_paths", "learn");
  if (excludePaths !== undefined) {
    for (let i = 0; i < excludePaths.length; i++) {
      const error = validateLearnPathPattern(excludePaths[i] as string);
      if (error !== undefined) ctx.add(`learn.exclude_paths[${i}]`, error);
    }
  }

  const lookbackDays = ctx.positiveInteger(
    table,
    "lookback_days",
    "learn",
    DEFAULT_LEARN_LOOKBACK_DAYS,
  );
  const everyMs = validateEvery(ctx, table, "learn", DEFAULT_LEARN_EVERY_MS);
  const rawPrefix = ctx.optionalString(table, "branch_prefix", "learn");
  let branchPrefix = DEFAULT_LEARN_BRANCH_PREFIX;
  if (rawPrefix !== undefined) {
    if (!isSafeBranchPrefix(rawPrefix)) {
      ctx.add(
        "learn.branch_prefix",
        'must be a safe git branch prefix (alphanumeric start, no "..", whitespace, or trailing slash)',
      );
    } else {
      branchPrefix = rawPrefix;
    }
  }
  const maxItemsPerRun = ctx.positiveInteger(
    table,
    "max_items_per_run",
    "learn",
    DEFAULT_LEARN_MAX_ITEMS,
  );
  const runGate = ctx.optionalBool(table, "run_gate", "learn", true);

  return {
    prompt,
    targets,
    ...(includePaths === undefined ? {} : { includePaths }),
    ...(excludePaths === undefined ? {} : { excludePaths }),
    lookbackDays,
    ...(everyMs === undefined ? {} : { everyMs }),
    branchPrefix,
    maxItemsPerRun,
    runGate,
  };
}

/**
 * Validate the optional `[release]` block; undefined when absent. No
 * `eligible` (there is no tracker queue behind a release) and no `every` (a
 * release only ever runs on an explicit request, never on a schedule).
 */
function validateRelease(ctx: Ctx, root: Record<string, unknown>): ReleaseConfig | undefined {
  const table = root.release;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("release", "must be a table");
    return undefined;
  }
  let prompt = ctx.requiredString(table, "prompt", "release") ?? "";
  if (prompt.length > 0 && !isSafeRelativePromptPath(prompt)) {
    ctx.add("release.prompt", 'must be a relative path without ".." segments or NUL bytes');
    prompt = "";
  }
  return { prompt };
}

/** Validate the optional `[review]` green-gate PR block; undefined when absent. */
function validateReview(ctx: Ctx, root: Record<string, unknown>): ReviewGateConfig | undefined {
  const table = root.review;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("review", "must be a table");
    return undefined;
  }
  const waitForCi = ctx.optionalBool(table, "wait_for_ci", "review", DEFAULT_REVIEW_GATE.waitForCi);
  const reviewers = ctx.stringArray(table, "reviewers", "review") ?? [
    ...DEFAULT_REVIEW_GATE.reviewers,
  ];
  const maxFixAttempts = ctx.positiveInteger(
    table,
    "max_fix_attempts",
    "review",
    DEFAULT_REVIEW_GATE.maxFixAttempts,
  );
  const openAsDraftUntilGreen = ctx.optionalBool(
    table,
    "open_as_draft_until_green",
    "review",
    DEFAULT_REVIEW_GATE.openAsDraftUntilGreen,
  );
  const notifyAssignee = ctx.optionalString(table, "notify_assignee", "review");
  const settleWindowMs = ctx.durationMs(
    table,
    "settle_window",
    "review",
    DEFAULT_REVIEW_GATE.settleWindowMs,
  );
  return {
    waitForCi,
    reviewers,
    maxFixAttempts,
    openAsDraftUntilGreen,
    settleWindowMs,
    ...(notifyAssignee === undefined ? {} : { notifyAssignee }),
  };
}

/** Validate the optional `[telemetry]` block; undefined when absent. */
function validateTelemetry(
  ctx: Ctx,
  root: Record<string, unknown>,
): TelemetryProjectConfig | undefined {
  const table = root.telemetry;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("telemetry", "must be a table");
    return undefined;
  }
  const enabled = ctx.optionalBool(table, "enabled", "telemetry", true);
  return { enabled };
}

/**
 * Parse an optional retention window duration: a duration string like `"30d"`
 * or `"24h"`, or `"off"` / `"unlimited"` to disable pruning for that tier.
 */
function parseOptionalRetentionWindow(
  ctx: Ctx,
  table: Record<string, unknown>,
  key: string,
  fallbackMs: number,
): number | undefined {
  const value = table[key];
  if (value === undefined) return fallbackMs;
  if (value === "off" || value === "unlimited") return undefined;
  if (typeof value !== "string") {
    ctx.add(`retention.${key}`, 'must be a duration string like "30d", or "off"/"unlimited"');
    return fallbackMs;
  }
  const ms = parseRetentionDuration(value);
  if (ms === null || ms === 0) {
    ctx.add(
      `retention.${key}`,
      `is not a valid positive duration: ${JSON.stringify(value)} (use e.g. "30d" or "off")`,
    );
    return fallbackMs;
  }
  return ms;
}

/** Validate the optional `[retention]` block; undefined when absent. */
function validateRetention(ctx: Ctx, root: Record<string, unknown>): RetentionConfig | undefined {
  const table = root.retention;
  if (table === undefined) return undefined;
  if (!isTable(table)) {
    ctx.add("retention", "must be a table");
    return undefined;
  }
  const enabled = ctx.optionalBool(table, "enabled", "retention", DEFAULT_RETENTION.enabled);
  const retainRunsMs = parseOptionalRetentionWindow(ctx, table, "runs", DEFAULT_RETENTION_MS);
  const retainEventsMs = parseOptionalRetentionWindow(ctx, table, "events", DEFAULT_RETENTION_MS);
  const retainArtifactsMs = parseOptionalRetentionWindow(
    ctx,
    table,
    "artifacts",
    DEFAULT_RETENTION_MS,
  );
  let maxArtifactBytes: number | undefined = DEFAULT_MAX_ARTIFACT_BYTES;
  const maxBytesRaw = table.max_artifact_bytes;
  if (maxBytesRaw !== undefined) {
    if (maxBytesRaw === "off" || maxBytesRaw === "unlimited" || maxBytesRaw === 0) {
      maxArtifactBytes = undefined;
    } else if (
      typeof maxBytesRaw === "number" &&
      Number.isInteger(maxBytesRaw) &&
      maxBytesRaw > 0
    ) {
      maxArtifactBytes = maxBytesRaw;
    } else {
      ctx.add("retention.max_artifact_bytes", 'must be a positive integer, 0, or "unlimited"');
    }
  }
  return {
    enabled,
    ...(retainRunsMs === undefined ? {} : { retainRunsMs }),
    ...(retainEventsMs === undefined ? {} : { retainEventsMs }),
    ...(retainArtifactsMs === undefined ? {} : { retainArtifactsMs }),
    ...(maxArtifactBytes === undefined ? {} : { maxArtifactBytes }),
  };
}

/**
 * Deep-merge two TOML tables, with `override` winning: nested tables merge
 * recursively; arrays and scalars from `override` replace those in `base`. Used
 * to layer a repo's config over the global account defaults.
 */
export function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const existing = result[key];
    if (isTable(existing) && isTable(value)) {
      result[key] = deepMerge(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export interface StripUntrustedResult {
  table: Record<string, unknown>;
  strippedKeys: string[];
}

/**
 * Strip host-execution and host-access keys (`agent.binary`, `agent.extra_args`,
 * `backend.forward_env`, `backend.mounts`) from a repository-committed config
 * table so untrusted repos cannot override host executable paths, inject
 * arbitrary CLI flags, forward host environment variables, or bind-mount host
 * paths into containers. Operator-owned `global` and `deployment` layers (and
 * external operator-owned `--config` / greenroom files) may still set them.
 */
export function stripUntrustedRepoKeys(table: Record<string, unknown>): StripUntrustedResult {
  const strippedKeys: string[] = [];
  let nextTable: Record<string, unknown> = table;

  if (isTable(table.agent)) {
    const agentStripped: string[] = [];
    if ("binary" in table.agent) agentStripped.push("agent.binary");
    if ("extra_args" in table.agent) agentStripped.push("agent.extra_args");
    if (agentStripped.length > 0) {
      strippedKeys.push(...agentStripped);
      const { binary: _binary, extra_args: _extraArgs, ...safeAgent } = table.agent;
      if (Object.keys(safeAgent).length === 0) {
        const { agent: _agent, ...rest } = nextTable;
        nextTable = rest;
      } else {
        nextTable = { ...nextTable, agent: safeAgent };
      }
    }
  }

  if (isTable(table.backend)) {
    const backendStripped: string[] = [];
    if ("forward_env" in table.backend) backendStripped.push("backend.forward_env");
    if ("mounts" in table.backend) backendStripped.push("backend.mounts");
    if (backendStripped.length > 0) {
      strippedKeys.push(...backendStripped);
      const { forward_env: _forwardEnv, mounts: _mounts, ...safeBackend } = table.backend;
      if (Object.keys(safeBackend).length === 0) {
        const { backend: _backend, ...rest } = nextTable;
        nextTable = rest;
      } else {
        nextTable = { ...nextTable, backend: safeBackend };
      }
    }
  }

  return { table: nextTable, strippedKeys };
}

export interface ParseMergedConfigOptions {
  /**
   * Whether to strip host-execution keys (`agent.binary`, `agent.extra_args`)
   * from the repo layer. Defaults to `true` (safe default for repo-committed
   * configs); pass `false` only for operator-owned config files located outside
   * the repository checkout.
   */
  stripUntrustedRepoKeys?: boolean;
  /** Optional callback receiving the dotted key names stripped from the repo layer. */
  onStrippedRepoKeys?: (keys: string[]) => void;
}

/**
 * Parse a repo config layered over optional global account settings (`repo` wins
 * over `global`) and optional per-repo deployment config (`deployment` wins over
 * `repo`), then validate the merged result.
 *
 * Precedence: built-in defaults < global < repo < deployment.
 * Security: `agent.binary` and `agent.extra_args` are stripped from the repo
 * layer by default so only operator-owned layers can set them.
 * Exception: `[telemetry].enabled = false` in any layer disables telemetry
 * (most restrictive wins).
 */
export function parseMergedConfig(
  repoToml: string,
  globalToml?: string,
  deploymentToml?: string,
  options?: ParseMergedConfigOptions,
): Result<GhostrailConfig> {
  const repo = parseTomlTable(repoToml, "config");
  if (!repo.ok) return repo;

  const shouldStrip = options?.stripUntrustedRepoKeys ?? true;
  const stripped = shouldStrip
    ? stripUntrustedRepoKeys(repo.value)
    : { table: repo.value, strippedKeys: [] };
  if (stripped.strippedKeys.length > 0) {
    options?.onStrippedRepoKeys?.(stripped.strippedKeys);
  }
  let merged: Record<string, unknown> = stripped.table;
  const telemetryDisabled = [repo.value];

  if (globalToml !== undefined) {
    const global = parseTomlTable(globalToml, "global settings");
    if (!global.ok) return global;
    merged = deepMerge(global.value, merged);
    telemetryDisabled.push(global.value);
  }

  if (deploymentToml !== undefined) {
    const deployment = parseTomlTable(deploymentToml, "deployment config");
    if (!deployment.ok) return deployment;
    merged = deepMerge(merged, deployment.value);
    telemetryDisabled.push(deployment.value);
  }

  // Telemetry opt-out is most-restrictive-wins across layers.
  const anyDisabled = telemetryDisabled.some(
    (doc) => isTable(doc.telemetry) && doc.telemetry.enabled === false,
  );
  if (anyDisabled && isTable(merged.telemetry)) {
    merged = { ...merged, telemetry: { ...merged.telemetry, enabled: false } };
  }

  return validateConfigObject(merged);
}

/** Parse raw TOML text into a top-level table, or return a root ConfigError. */
export function parseTomlTable(toml: string, label: string): Result<Record<string, unknown>> {
  let root: unknown;
  try {
    root = parseToml(toml);
  } catch (error) {
    const message = error instanceof TomlError ? error.message : String(error);
    return err([{ path: "", message: `invalid TOML in ${label}: ${message}` }]);
  }
  if (!isTable(root)) return err([{ path: "", message: `${label} must be a TOML table` }]);
  return ok(root);
}

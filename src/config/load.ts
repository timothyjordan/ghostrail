import { TomlError, parse as parseToml } from "smol-toml";
import { parseDuration } from "./duration.js";
import { type ConfigError, type Result, err, ok } from "./result.js";
import {
  type AgentConfig,
  BACKEND_KINDS,
  type BackendConfig,
  type BackendKind,
  DEFAULT_ALLOWED_TOOLS,
  DEFAULT_BACKEND_KIND,
  DEFAULT_BASE_BRANCH,
  DEFAULT_GUARDRAILS,
  type EligibleFilter,
  type FactoryConfig,
  type GateConfig,
  type GhostrailConfig,
  type Guardrails,
  type OutputConfig,
  SOURCE_KINDS,
  type SourceConfig,
  type SourceKind,
} from "./schema.js";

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
  const baseBranch = ctx.optionalString(table, "base_branch", "factory") ?? DEFAULT_BASE_BRANCH;
  return { name, baseBranch };
}

function validateEligible(ctx: Ctx, source: Record<string, unknown>): EligibleFilter {
  const raw = source.eligible;
  if (raw === undefined) return { labels: [], unassigned: true };
  if (!isTable(raw)) {
    ctx.add("source.eligible", "must be a table");
    return { labels: [], unassigned: true };
  }
  const state = ctx.optionalString(raw, "state", "source.eligible");
  const unassigned = ctx.optionalBool(raw, "unassigned", "source.eligible", true);

  let labels: string[] = [];
  const label = raw.label;
  if (typeof label === "string" && label.length > 0) {
    labels = [label];
  } else if (Array.isArray(label) && label.every((l) => typeof l === "string" && l.length > 0)) {
    labels = label as string[];
  } else if (label !== undefined) {
    ctx.add("source.eligible.label", "must be a non-empty string or an array of non-empty strings");
  }

  return state === undefined ? { labels, unassigned } : { state, labels, unassigned };
}

function validateSource(ctx: Ctx, root: Record<string, unknown>): SourceConfig {
  const table = root.source;
  if (!isTable(table)) {
    ctx.add("source", "is required");
    return { kind: "linear", eligible: { labels: [], unassigned: true } };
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
  const project = ctx.optionalString(table, "project", "source");
  const eligible = validateEligible(ctx, table);
  return project === undefined ? { kind, eligible } : { kind, project, eligible };
}

function validateAgent(ctx: Ctx, root: Record<string, unknown>): AgentConfig {
  const table = root.agent;
  if (!isTable(table)) {
    ctx.add("agent", "is required");
    return { kind: "claude-code", prompt: "", allowedTools: [...DEFAULT_ALLOWED_TOOLS] };
  }
  const kind = ctx.requiredString(table, "kind", "agent") ?? "claude-code";
  const prompt = ctx.requiredString(table, "prompt", "agent") ?? "";
  const allowedTools = ctx.stringArray(table, "allowed_tools", "agent") ?? [
    ...DEFAULT_ALLOWED_TOOLS,
  ];
  return { kind, prompt, allowedTools };
}

function validateBackend(ctx: Ctx, root: Record<string, unknown>): BackendConfig {
  const table = root.backend;
  if (table === undefined) return { kind: DEFAULT_BACKEND_KIND };
  if (!isTable(table)) {
    ctx.add("backend", "must be a table");
    return { kind: DEFAULT_BACKEND_KIND };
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
  const image = ctx.optionalString(table, "image", "backend");
  return image === undefined ? { kind } : { kind, image };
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
    budgetUsdPerItem: ctx.positiveNumber(
      table,
      "budget_usd_per_item",
      "guardrails",
      DEFAULT_GUARDRAILS.budgetUsdPerItem,
    ),
    timeoutMs: ctx.durationMs(table, "timeout", "guardrails", DEFAULT_GUARDRAILS.timeoutMs),
    maxCostUsdPerRun: ctx.positiveNumber(
      table,
      "max_cost_usd_per_run",
      "guardrails",
      DEFAULT_GUARDRAILS.maxCostUsdPerRun,
    ),
    claimTtlMs: ctx.durationMs(table, "claim_ttl", "guardrails", DEFAULT_GUARDRAILS.claimTtlMs),
  };
}

function validateOutput(ctx: Ctx, root: Record<string, unknown>): OutputConfig {
  const table = root.output;
  if (table === undefined) return { openPr: true, autoMerge: false };
  if (!isTable(table)) {
    ctx.add("output", "must be a table");
    return { openPr: true, autoMerge: false };
  }
  return {
    openPr: ctx.optionalBool(table, "open_pr", "output", true),
    autoMerge: ctx.optionalBool(table, "auto_merge", "output", false),
  };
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

  const ctx = new Ctx();
  const config: GhostrailConfig = {
    factory: validateFactory(ctx, root),
    source: validateSource(ctx, root),
    agent: validateAgent(ctx, root),
    backend: validateBackend(ctx, root),
    gate: validateGate(ctx, root),
    guardrails: validateGuardrails(ctx, root),
    output: validateOutput(ctx, root),
  };

  return ctx.errors.length > 0 ? err(ctx.errors) : ok(config);
}

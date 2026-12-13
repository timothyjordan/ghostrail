import process from "node:process";
import {
  BACKEND_KINDS,
  type BackendKind,
  SOURCE_KINDS,
  type SourceKind,
} from "../config/schema.js";

export const TELEMETRY_EVENT_NAMES = [
  "cli_command_completed",
  "factory_init_completed",
  "factory_doctor_completed",
  "factory_run_completed",
  "factory_respond_completed",
  "factory_triage_completed",
] as const;
export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

export const ALLOWED_COMMANDS = [
  "init",
  "install",
  "uninstall",
  "skill",
  "self-update",
  "image",
  "secrets-setup",
  "run",
  "watch",
  "triage",
  "respond",
  "learn",
  "release",
  "board",
  "dashboard",
  "start",
  "stop",
  "status",
  "doctor",
  "ls",
  "artifacts",
  "claude-setup",
  "config",
  "prune",
  "maintain",
  "telemetry",
  "help",
  "version",
  "unknown",
] as const;
export type AllowedCommand = (typeof ALLOWED_COMMANDS)[number];

export const AGENT_KINDS = [
  "claude-code",
  "codex",
  "gemini",
  "opencode",
  "aider",
  "strands",
  "acp",
] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const ALLOWED_CHECK_IDS = [
  "config",
  "prompt:agent.prompt",
  "prompt:respond.prompt",
  "prompt:triage.prompt",
  "prompt:learn.prompt",
  "gate",
  "backend",
  "claude-profile",
  "credential:claude-auth",
  "credential:linear",
  "credential:github",
  "probe:claude-auth",
  "probe:linear-auth",
  "probe:github-auth",
  "respond:ignore-authors",
  "history",
  "component:ci",
  "component:pr-review",
  "component:reporig",
  "component:agent",
] as const;
export type AllowedCheckId = (typeof ALLOWED_CHECK_IDS)[number];

export const DURATION_BUCKETS = ["<1s", "1-10s", "10-60s", ">60s"] as const;
export type DurationBucket = (typeof DURATION_BUCKETS)[number];

export const EXIT_CODE_BUCKETS = ["0", "1", "other"] as const;
export type ExitCodeBucket = (typeof EXIT_CODE_BUCKETS)[number];

export const OS_PLATFORMS = ["darwin", "linux", "win32", "other"] as const;
export type OsPlatform = (typeof OS_PLATFORMS)[number];

export const OS_ARCHS = ["arm64", "x64", "other"] as const;
export type OsArch = (typeof OS_ARCHS)[number];

export const RUN_OUTCOMES = ["done", "blocked", "failed", "noop", "skipped"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

export const RESPOND_TRIGGERS = [
  "human_comment",
  "ci_failure",
  "pr_review",
  "merge_command",
] as const;
export type RespondTrigger = (typeof RESPOND_TRIGGERS)[number];

export const RESPOND_OUTCOMES = [
  "responded",
  "blocked",
  "failed",
  "noop",
  "green",
  "escalated",
] as const;
export type RespondOutcome = (typeof RESPOND_OUTCOMES)[number];

export const TRIAGE_OUTCOMES = ["split", "noop", "failed"] as const;
export type TriageOutcome = (typeof TRIAGE_OUTCOMES)[number];

export interface TelemetryBaseProperties {
  cli_version: string;
  os_platform: OsPlatform;
  os_arch: OsArch;
  node_major: number;
  is_tty: boolean;
}

export type TelemetryEvent =
  | {
      event: "cli_command_completed";
      properties: {
        command: AllowedCommand;
        exit_code_bucket: ExitCodeBucket;
        duration_ms_bucket: DurationBucket;
      };
    }
  | {
      event: "factory_init_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        has_reporig: boolean;
        has_ci: boolean;
        has_pr_review: boolean;
        interactive: boolean;
      };
    }
  | {
      event: "factory_doctor_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        quick: boolean;
        pass_count: number;
        warn_count: number;
        fail_count: number;
        failed_check_ids: AllowedCheckId[];
      };
    }
  | {
      event: "factory_run_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        outcome: RunOutcome;
        duration_ms_bucket: DurationBucket;
      };
    }
  | {
      event: "factory_respond_completed";
      properties: {
        agent_kind: AgentKind | "other";
        trigger: RespondTrigger;
        outcome: RespondOutcome;
      };
    }
  | {
      event: "factory_triage_completed";
      properties: {
        agent_kind: AgentKind | "other";
        outcome: TriageOutcome;
      };
    };

export type Ga4ParamValue = string | number;

export interface Ga4Event {
  name: TelemetryEventName;
  params: Record<string, Ga4ParamValue>;
}

export interface Ga4MpPayload {
  client_id: string;
  events: Ga4Event[];
}

const EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);
const COMMAND_SET = new Set<string>(ALLOWED_COMMANDS);
const AGENT_KIND_SET = new Set<string>(AGENT_KINDS);
const BACKEND_KIND_SET = new Set<string>(BACKEND_KINDS);
const SOURCE_KIND_SET = new Set<string>(SOURCE_KINDS);
const CHECK_ID_SET = new Set<string>(ALLOWED_CHECK_IDS);
const DURATION_BUCKET_SET = new Set<string>(DURATION_BUCKETS);
const EXIT_CODE_BUCKET_SET = new Set<string>(EXIT_CODE_BUCKETS);
const OS_PLATFORM_SET = new Set<string>(OS_PLATFORMS);
const OS_ARCH_SET = new Set<string>(OS_ARCHS);
const RUN_OUTCOME_SET = new Set<string>(RUN_OUTCOMES);
const RESPOND_TRIGGER_SET = new Set<string>(RESPOND_TRIGGERS);
const RESPOND_OUTCOME_SET = new Set<string>(RESPOND_OUTCOMES);
const TRIAGE_OUTCOME_SET = new Set<string>(TRIAGE_OUTCOMES);

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Bucket elapsed duration in milliseconds into coarse privacy-safe ranges. */
export function bucketDurationMs(ms: number): DurationBucket {
  if (!Number.isFinite(ms) || ms < 1_000) return "<1s";
  if (ms < 10_000) return "1-10s";
  if (ms < 60_000) return "10-60s";
  return ">60s";
}

/** Bucket a process exit code into "0", "1", or "other". */
export function bucketExitCode(code: number): ExitCodeBucket {
  if (code === 0) return "0";
  if (code === 1) return "1";
  return "other";
}

/** Coerce a command token to an allowlisted CLI command name. */
export function sanitizeCommand(value: unknown): AllowedCommand {
  if (typeof value === "string" && COMMAND_SET.has(value)) {
    return value as AllowedCommand;
  }
  return "unknown";
}

/** Coerce an agent kind string to an allowlisted value or "other". */
export function sanitizeAgentKind(value: unknown): AgentKind | "other" {
  if (typeof value === "string" && AGENT_KIND_SET.has(value)) {
    return value as AgentKind;
  }
  return "other";
}

/** Coerce a backend kind string to an allowlisted value or "other". */
export function sanitizeBackendKind(value: unknown): BackendKind | "other" {
  if (typeof value === "string" && BACKEND_KIND_SET.has(value)) {
    return value as BackendKind;
  }
  return "other";
}

/** Coerce a source kind string to an allowlisted value or "other". */
export function sanitizeSourceKind(value: unknown): SourceKind | "other" {
  if (typeof value === "string" && SOURCE_KIND_SET.has(value)) {
    return value as SourceKind;
  }
  return "other";
}

/** Filter a list of check IDs down to known static doctor check IDs. */
export function sanitizeCheckIds(values: unknown): AllowedCheckId[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<AllowedCheckId>();
  for (const item of values) {
    if (typeof item === "string" && CHECK_ID_SET.has(item)) {
      seen.add(item as AllowedCheckId);
    }
  }
  return [...seen];
}

const MAX_GA4_PARAM_LENGTH = 100;

/**
 * Filter, deduplicate, and sort failed doctor check IDs into a GA4-safe
 * comma-separated string capped at 100 characters without truncating mid-ID.
 */
export function formatFailedCheckIds(values: unknown): string {
  const sorted = sanitizeCheckIds(values).sort();
  if (sorted.length === 0) return "none";

  let out = "";
  for (const id of sorted) {
    const candidate = out.length === 0 ? id : `${out},${id}`;
    if (candidate.length > MAX_GA4_PARAM_LENGTH) break;
    out = candidate;
  }
  return out.length > 0 ? out : "none";
}

function boolToGa4String(value: unknown): "true" | "false" {
  return value ? "true" : "false";
}

function sanitizeVersion(value: unknown): string {
  if (typeof value === "string" && SEMVER_RE.test(value)) {
    return value;
  }
  return "unknown";
}

function sanitizePlatform(value: unknown): OsPlatform {
  if (typeof value === "string" && OS_PLATFORM_SET.has(value)) {
    return value as OsPlatform;
  }
  return "other";
}

function sanitizeArch(value: unknown): OsArch {
  if (typeof value === "string" && OS_ARCH_SET.has(value)) {
    return value as OsArch;
  }
  return "other";
}

function sanitizeNonNegativeInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return 0;
}

function sanitizeEnum<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  fallback: T,
): T {
  if (typeof value === "string" && allowed.has(value)) {
    return value as T;
  }
  return fallback;
}

/** Collect allowlisted runtime metadata for telemetry events. */
export function collectBaseProperties(
  cliVersion: string,
  isTty: boolean,
  runtime: {
    platform?: string;
    arch?: string;
    nodeVersion?: string;
  } = {},
): TelemetryBaseProperties {
  const nodeVersion = runtime.nodeVersion ?? process.versions.node ?? "0";
  const majorRaw = Number.parseInt(nodeVersion.split(".")[0] ?? "0", 10);
  return {
    cli_version: sanitizeVersion(cliVersion),
    os_platform: sanitizePlatform(runtime.platform ?? process.platform),
    os_arch: sanitizeArch(runtime.arch ?? process.arch),
    node_major: sanitizeNonNegativeInt(majorRaw),
    is_tty: Boolean(isTty),
  };
}

/**
 * Pure allowlist sanitizer. Copies only declared allowlisted keys for the event
 * plus GA4 base and session parameters. Unknown keys are stripped, disallowed
 * enum values are coerced or dropped, booleans are stringified, and all values
 * stay within GA4 Measurement Protocol limits.
 */
export function sanitizeEvent(
  event: TelemetryEvent,
  base: TelemetryBaseProperties,
  clientId: string,
  sessionId: string,
): Ga4MpPayload {
  if (typeof event?.event !== "string" || !EVENT_NAME_SET.has(event.event)) {
    throw new RangeError(`Disallowed telemetry event name: ${String(event?.event)}`);
  }

  const baseParams: Record<string, Ga4ParamValue> = {
    app_name: "cli",
    cli_version: sanitizeVersion(base.cli_version),
    os_platform: sanitizePlatform(base.os_platform),
    os_arch: sanitizeArch(base.os_arch),
    node_major: sanitizeNonNegativeInt(base.node_major),
    is_tty: boolToGa4String(base.is_tty),
    session_id: String(sessionId).slice(0, MAX_GA4_PARAM_LENGTH),
    engagement_time_msec: 1,
  };

  const raw = (event.properties ?? {}) as Record<string, unknown>;
  let eventParams: Record<string, Ga4ParamValue>;

  switch (event.event) {
    case "cli_command_completed":
      eventParams = {
        command: sanitizeCommand(raw.command),
        exit_code_bucket: sanitizeEnum<ExitCodeBucket>(
          raw.exit_code_bucket,
          EXIT_CODE_BUCKET_SET,
          "other",
        ),
        duration_ms_bucket: sanitizeEnum<DurationBucket>(
          raw.duration_ms_bucket,
          DURATION_BUCKET_SET,
          "<1s",
        ),
      };
      break;
    case "factory_init_completed":
      eventParams = {
        agent_kind: sanitizeAgentKind(raw.agent_kind),
        backend_kind: sanitizeBackendKind(raw.backend_kind),
        source_kind: sanitizeSourceKind(raw.source_kind),
        has_reporig: boolToGa4String(raw.has_reporig),
        has_ci: boolToGa4String(raw.has_ci),
        has_pr_review: boolToGa4String(raw.has_pr_review),
        interactive: boolToGa4String(raw.interactive),
      };
      break;
    case "factory_doctor_completed":
      eventParams = {
        agent_kind: sanitizeAgentKind(raw.agent_kind),
        backend_kind: sanitizeBackendKind(raw.backend_kind),
        source_kind: sanitizeSourceKind(raw.source_kind),
        quick: boolToGa4String(raw.quick),
        pass_count: sanitizeNonNegativeInt(raw.pass_count),
        warn_count: sanitizeNonNegativeInt(raw.warn_count),
        fail_count: sanitizeNonNegativeInt(raw.fail_count),
        failed_check_ids: formatFailedCheckIds(raw.failed_check_ids),
      };
      break;
    case "factory_run_completed":
      eventParams = {
        agent_kind: sanitizeAgentKind(raw.agent_kind),
        backend_kind: sanitizeBackendKind(raw.backend_kind),
        source_kind: sanitizeSourceKind(raw.source_kind),
        outcome: sanitizeEnum<RunOutcome>(raw.outcome, RUN_OUTCOME_SET, "failed"),
        duration_ms_bucket: sanitizeEnum<DurationBucket>(
          raw.duration_ms_bucket,
          DURATION_BUCKET_SET,
          "<1s",
        ),
      };
      break;
    case "factory_respond_completed":
      eventParams = {
        agent_kind: sanitizeAgentKind(raw.agent_kind),
        trigger: sanitizeEnum<RespondTrigger>(raw.trigger, RESPOND_TRIGGER_SET, "human_comment"),
        outcome: sanitizeEnum<RespondOutcome>(raw.outcome, RESPOND_OUTCOME_SET, "failed"),
      };
      break;
    case "factory_triage_completed":
      eventParams = {
        agent_kind: sanitizeAgentKind(raw.agent_kind),
        outcome: sanitizeEnum<TriageOutcome>(raw.outcome, TRIAGE_OUTCOME_SET, "failed"),
      };
      break;
  }

  return {
    client_id: clientId,
    events: [
      {
        name: event.event,
        params: {
          ...baseParams,
          ...eventParams,
        },
      },
    ],
  };
}

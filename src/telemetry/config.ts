import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { TelemetryProjectConfig } from "../config/schema.js";
import { resolveGlobalDir } from "../global/store.js";

export const TELEMETRY_STATE_FILE = "telemetry.json";

export interface TelemetryState {
  /** Random UUID v4, never derived from user, host, or repo identity. */
  anonymousId: string;
  /** True after the one-time notice has been printed to stderr. */
  noticeShown: boolean;
  /** Explicit user preference set via `ghostrail telemetry enable|disable`. */
  enabled?: boolean;
}

export type TelemetryDecisionReason =
  | "enabled"
  | "do_not_track"
  | "env_disabled"
  | "ci_default"
  | "global_config_disabled"
  | "project_config_disabled";

export interface TelemetryDecision {
  enabled: boolean;
  reason: TelemetryDecisionReason;
}

export const TELEMETRY_NOTICE_TEXT = [
  "Ghostrail collects anonymous usage metrics (command names, adapter kinds, OS/Node version).",
  "No code, prompts, repo names, paths, or personal data are ever collected.",
  "Opt out anytime: `ghostrail telemetry disable` or set DO_NOT_TRACK=1.",
  "Details: https://ghostrail.dev/privacy",
].join("\n");

function normalizedEnv(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function isTruthyFlag(value: string | undefined): boolean {
  const norm = normalizedEnv(value);
  return norm === "1" || norm === "true";
}

function isFalsyTelemetryFlag(value: string | undefined): boolean {
  const norm = normalizedEnv(value);
  return norm === "0" || norm === "false" || norm === "off" || norm === "no";
}

/**
 * Resolve whether telemetry is enabled according to strict opt-out precedence:
 * 1. DO_NOT_TRACK=1|true
 * 2. GHOSTRAIL_TELEMETRY=0|false|off|no
 * 3. CI=1|true (unless GHOSTRAIL_TELEMETRY=1|true)
 * 4. Global persisted preference (`enabled: false`)
 * 5. Project config (`[telemetry] enabled = false`)
 * 6. Otherwise enabled
 */
export function resolveTelemetryEnabled(
  env: Record<string, string | undefined>,
  globalState?: TelemetryState,
  projectConfig?: TelemetryProjectConfig,
): TelemetryDecision {
  if (isTruthyFlag(env.DO_NOT_TRACK)) {
    return { enabled: false, reason: "do_not_track" };
  }
  if (isFalsyTelemetryFlag(env.GHOSTRAIL_TELEMETRY)) {
    return { enabled: false, reason: "env_disabled" };
  }
  if (isTruthyFlag(env.CI) && !isTruthyFlag(env.GHOSTRAIL_TELEMETRY)) {
    return { enabled: false, reason: "ci_default" };
  }
  if (globalState?.enabled === false) {
    return { enabled: false, reason: "global_config_disabled" };
  }
  if (projectConfig?.enabled === false) {
    return { enabled: false, reason: "project_config_disabled" };
  }
  return { enabled: true, reason: "enabled" };
}

/** Resolve the path to `<globalConfigDir>/telemetry.json`. */
export function telemetryStatePath(
  env: Record<string, string | undefined>,
  home = homedir(),
): string {
  return join(resolveGlobalDir(env, home), TELEMETRY_STATE_FILE);
}

/** Read persisted telemetry state, or return undefined when missing or invalid. */
export async function readTelemetryState(filePath: string): Promise<TelemetryState | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.anonymousId !== "string" ||
      parsed.anonymousId.length === 0 ||
      typeof parsed.noticeShown !== "boolean"
    ) {
      return undefined;
    }
    const state: TelemetryState = {
      anonymousId: parsed.anonymousId,
      noticeShown: parsed.noticeShown,
    };
    if (typeof parsed.enabled === "boolean") {
      state.enabled = parsed.enabled;
    }
    return state;
  } catch {
    return undefined;
  }
}

/** Persist telemetry state to `<globalConfigDir>/telemetry.json`. */
export async function writeTelemetryState(filePath: string, state: TelemetryState): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/**
 * Load persisted telemetry state or create a fresh one with a random UUID v4.
 * When `persist` is true and no valid state existed on disk, writes the newly
 * generated state so the anonymous ID stays stable across CLI invocations.
 */
export async function loadOrCreateTelemetryState(
  filePath: string,
  options: { persist?: boolean } = {},
): Promise<TelemetryState> {
  const existing = await readTelemetryState(filePath);
  if (existing !== undefined) return existing;
  const fresh: TelemetryState = {
    anonymousId: randomUUID(),
    noticeShown: false,
  };
  if (options.persist) {
    try {
      await writeTelemetryState(filePath, fresh);
    } catch {
      // Never fail a CLI command if the config directory is read-only.
    }
  }
  return fresh;
}

/**
 * Print the one-time telemetry notice to stderr on the first interactive
 * enabled run. Never writes to stdout and never prints when disabled or non-TTY.
 */
export function maybeShowTelemetryNotice(
  state: TelemetryState,
  decision: TelemetryDecision,
  writeErr: (text: string) => void,
  isTty: boolean,
): { shown: boolean; nextState: TelemetryState } {
  if (!decision.enabled || !isTty || state.noticeShown) {
    return { shown: false, nextState: state };
  }
  writeErr(`${TELEMETRY_NOTICE_TEXT}\n`);
  return {
    shown: true,
    nextState: {
      ...state,
      noticeShown: true,
    },
  };
}

/** Human-readable explanation of a telemetry decision reason. */
export function describeTelemetryReason(reason: TelemetryDecisionReason): string {
  switch (reason) {
    case "enabled":
      return "enabled (default)";
    case "do_not_track":
      return "DO_NOT_TRACK environment variable";
    case "env_disabled":
      return "GHOSTRAIL_TELEMETRY environment variable";
    case "ci_default":
      return "CI environment default";
    case "global_config_disabled":
      return "global config (ghostrail telemetry disable)";
    case "project_config_disabled":
      return "project config ([telemetry] enabled = false in ghostrail.toml)";
  }
}

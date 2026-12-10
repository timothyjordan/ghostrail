import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import type { TelemetryProjectConfig } from "../config/schema.js";
import { GA4_MEASUREMENT_ID, GA4_MP_API_SECRET } from "../generated/telemetry-config.js";
import {
  DEFAULT_GA4_ENDPOINT,
  type FetchLike,
  Ga4TelemetryClient,
  NoopTelemetryClient,
  type TelemetryClient,
} from "./client.js";
import {
  type TelemetryDecision,
  type TelemetryState,
  loadOrCreateTelemetryState,
  maybeShowTelemetryNotice,
  readTelemetryState,
  resolveTelemetryEnabled,
  telemetryStatePath,
  writeTelemetryState,
} from "./config.js";
import { collectBaseProperties } from "./schema.js";

export * from "./schema.js";
export * from "./config.js";
export * from "./client.js";

export interface TelemetrySessionOptions {
  env: Record<string, string | undefined>;
  cliVersion: string;
  isTty: boolean;
  writeErr: (text: string) => void;
  projectConfig?: TelemetryProjectConfig;
  fetchImpl?: FetchLike;
  home?: string;
}

export interface TelemetrySession {
  client: TelemetryClient;
  decision: TelemetryDecision;
  state?: TelemetryState;
}

/** Generate a random 16-hex-character GA4 session ID for a single CLI invocation. */
export function newSessionId(): string {
  return randomBytes(8).toString("hex");
}

function isTruthyDebugFlag(value: string | undefined): boolean {
  const norm = (value ?? "").trim().toLowerCase();
  return norm === "1" || norm === "true";
}

/**
 * Resolve telemetry opt-out state, print the one-time notice if eligible, and
 * return either a Ga4TelemetryClient or a NoopTelemetryClient.
 */
export async function createTelemetrySession(
  options: TelemetrySessionOptions,
): Promise<TelemetrySession> {
  const statePath = telemetryStatePath(options.env, options.home ?? homedir());
  const existingState = await readTelemetryState(statePath);
  const decision = resolveTelemetryEnabled(options.env, existingState, options.projectConfig);

  if (!decision.enabled) {
    return { client: new NoopTelemetryClient(), decision };
  }

  const measurementId = (
    options.env.GHOSTRAIL_GA4_MEASUREMENT_ID ??
    GA4_MEASUREMENT_ID ??
    ""
  ).trim();
  const apiSecret = (options.env.GHOSTRAIL_GA4_API_SECRET ?? GA4_MP_API_SECRET ?? "").trim();
  if (measurementId.length === 0 || apiSecret.length === 0) {
    return { client: new NoopTelemetryClient(), decision };
  }

  let state = existingState ?? (await loadOrCreateTelemetryState(statePath, { persist: true }));
  const notice = maybeShowTelemetryNotice(state, decision, options.writeErr, options.isTty);
  if (notice.shown) {
    state = notice.nextState;
    try {
      await writeTelemetryState(statePath, state);
    } catch {
      // Never fail a CLI command if the config directory is read-only.
    }
  }

  const endpoint = options.env.GHOSTRAIL_GA4_ENDPOINT ?? DEFAULT_GA4_ENDPOINT;
  const debug = isTruthyDebugFlag(options.env.GHOSTRAIL_GA4_DEBUG);
  const baseProperties = collectBaseProperties(options.cliVersion, options.isTty);

  const client = new Ga4TelemetryClient({
    measurementId,
    apiSecret,
    clientId: state.anonymousId,
    sessionId: newSessionId(),
    baseProperties,
    endpoint,
    debug,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });

  return { client, decision, state };
}

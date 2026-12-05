import { homedir } from "node:os";
import type { TelemetryProjectConfig } from "../config/schema.js";
import {
  DEFAULT_POSTHOG_HOST,
  DEFAULT_POSTHOG_KEY,
  type FetchLike,
  NoopTelemetryClient,
  PostHogTelemetryClient,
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
  now?: () => Date;
}

export interface TelemetrySession {
  client: TelemetryClient;
  decision: TelemetryDecision;
  state?: TelemetryState;
}

/**
 * Resolve telemetry opt-out state, print the one-time notice if eligible, and
 * return either a PostHogTelemetryClient or a NoopTelemetryClient.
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

  const host = options.env.GHOSTRAIL_POSTHOG_HOST ?? DEFAULT_POSTHOG_HOST;
  const apiKey = options.env.GHOSTRAIL_POSTHOG_KEY ?? DEFAULT_POSTHOG_KEY;
  const baseProperties = collectBaseProperties(options.cliVersion, options.isTty);

  const client =
    apiKey.trim().length > 0
      ? new PostHogTelemetryClient({
          apiKey,
          distinctId: state.anonymousId,
          baseProperties,
          host,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          ...(options.now === undefined ? {} : { now: options.now }),
        })
      : new NoopTelemetryClient();

  return { client, decision, state };
}

import {
  type Ga4MpPayload,
  type TelemetryBaseProperties,
  type TelemetryEvent,
  sanitizeEvent,
} from "./schema.js";

export const DEFAULT_GA4_ENDPOINT = "https://www.google-analytics.com";
export const DEFAULT_TELEMETRY_TIMEOUT_MS = 1_500;

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number }>;

export interface TelemetryClient {
  track(event: TelemetryEvent): void;
  flush(timeoutMs?: number): Promise<void>;
}

export class NoopTelemetryClient implements TelemetryClient {
  track(_event: TelemetryEvent): void {}

  async flush(_timeoutMs?: number): Promise<void> {}
}

export interface Ga4ClientOptions {
  measurementId: string;
  apiSecret: string;
  clientId: string;
  sessionId: string;
  baseProperties: TelemetryBaseProperties;
  endpoint?: string;
  debug?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/**
 * Fire-and-forget GA4 Measurement Protocol client built on Node 22 native
 * `fetch`. Never throws, never writes to stdout or stderr, and caps every
 * request and flush to a short timeout so offline runs stay fast.
 */
export class Ga4TelemetryClient implements TelemetryClient {
  private readonly url: string;
  private readonly configured: boolean;
  private readonly clientId: string;
  private readonly sessionId: string;
  private readonly baseProperties: TelemetryBaseProperties;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly pending = new Set<Promise<void>>();

  constructor(options: Ga4ClientOptions) {
    const measurementId = options.measurementId.trim();
    const apiSecret = options.apiSecret.trim();
    this.configured = measurementId.length > 0 && apiSecret.length > 0;

    const rawEndpoint = (options.endpoint ?? DEFAULT_GA4_ENDPOINT).trim() || DEFAULT_GA4_ENDPOINT;
    const base = rawEndpoint.replace(/\/+$/, "");
    const path = options.debug ? "/debug/mp/collect" : "/mp/collect";
    this.url = `${base}${path}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;

    this.clientId = options.clientId;
    this.sessionId = options.sessionId;
    this.baseProperties = options.baseProperties;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TELEMETRY_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  }

  track(event: TelemetryEvent): void {
    if (!this.configured) return;

    let payload: Ga4MpPayload;
    try {
      payload = sanitizeEvent(event, this.baseProperties, this.clientId, this.sessionId);
    } catch {
      return;
    }

    const request = this.send(payload);
    this.pending.add(request);
    void request.finally(() => {
      this.pending.delete(request);
    });
  }

  async flush(timeoutMs = this.timeoutMs): Promise<void> {
    if (this.pending.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.pending]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs));
          timer.unref?.();
        }),
      ]);
    } catch {
      // Never throw on flush.
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async send(payload: Ga4MpPayload): Promise<void> {
    try {
      await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Silently discard network errors, DNS failures, and aborts.
    }
  }
}

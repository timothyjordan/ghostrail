import {
  type PostHogPayload,
  type TelemetryBaseProperties,
  type TelemetryEvent,
  sanitizeEvent,
} from "./schema.js";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
/**
 * Public PostHog project write key (ingest-only, safe to embed in open-source
 * clients). Override via `GHOSTRAIL_POSTHOG_KEY` for staging or tests.
 */
export const DEFAULT_POSTHOG_KEY = "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6";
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

export interface PostHogClientOptions {
  apiKey: string;
  distinctId: string;
  baseProperties: TelemetryBaseProperties;
  host?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

/**
 * Fire-and-forget PostHog HTTP `/capture/` client built on Node 22 native
 * `fetch`. Never throws, never writes to stdout or stderr, and caps every
 * request and flush to a short timeout so offline runs stay fast.
 */
export class PostHogTelemetryClient implements TelemetryClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly distinctId: string;
  private readonly baseProperties: TelemetryBaseProperties;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly pending = new Set<Promise<void>>();

  constructor(options: PostHogClientOptions) {
    const rawHost = (options.host ?? DEFAULT_POSTHOG_HOST).trim() || DEFAULT_POSTHOG_HOST;
    this.endpoint = `${rawHost.replace(/\/+$/, "")}/capture/`;
    this.apiKey = options.apiKey.trim();
    this.distinctId = options.distinctId;
    this.baseProperties = options.baseProperties;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TELEMETRY_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
    this.now = options.now ?? (() => new Date());
  }

  track(event: TelemetryEvent): void {
    if (this.apiKey.length === 0) return;

    let payload: PostHogPayload;
    try {
      payload = sanitizeEvent(
        event,
        this.baseProperties,
        this.distinctId,
        this.apiKey,
        this.now().toISOString(),
      );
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

  private async send(payload: PostHogPayload): Promise<void> {
    try {
      await this.fetchImpl(this.endpoint, {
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

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GA4_ENDPOINT,
  type FetchLike,
  Ga4TelemetryClient,
  NoopTelemetryClient,
  type TelemetryBaseProperties,
  createTelemetrySession,
} from "../../src/telemetry/index.js";

const BASE: TelemetryBaseProperties = {
  cli_version: "0.24.0",
  os_platform: "linux",
  os_arch: "x64",
  node_major: 22,
  is_tty: true,
};

const SESSION_ID = "0123456789abcdef";
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-telemetry-client-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Ga4TelemetryClient", () => {
  it("posts a sanitized GA4 Measurement Protocol payload with AbortSignal", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), ...(init === undefined ? {} : { init }) });
      return { ok: true, status: 204 };
    };

    const client = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "sec/ret+key",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      endpoint: `${DEFAULT_GA4_ENDPOINT}/`,
      fetchImpl,
    });

    client.track({
      event: "cli_command_completed",
      properties: {
        command: "doctor",
        exit_code_bucket: "0",
        duration_ms_bucket: "<1s",
      },
    });
    await client.flush();

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url).toBe(
      "https://www.google-analytics.com/mp/collect?measurement_id=G-TEST123456&api_secret=sec%2Fret%2Bkey",
    );
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(call?.init?.signal).toBeInstanceOf(AbortSignal);

    const body = JSON.parse(String(call?.init?.body));
    expect(body).toEqual({
      client_id: "11111111-2222-4333-8444-555555555555",
      events: [
        {
          name: "cli_command_completed",
          params: {
            app_name: "cli",
            cli_version: "0.24.0",
            os_platform: "linux",
            os_arch: "x64",
            node_major: 22,
            is_tty: "true",
            session_id: SESSION_ID,
            engagement_time_msec: 1,
            command: "doctor",
            exit_code_bucket: "0",
            duration_ms_bucket: "<1s",
          },
        },
      ],
    });
  });

  it("targets /debug/mp/collect when debug is true", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      calls.push(String(input));
      return { ok: true, status: 200 };
    };

    const client = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "secret-123",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      debug: true,
      fetchImpl,
    });

    client.track({
      event: "factory_triage_completed",
      properties: { agent_kind: "claude-code", outcome: "noop" },
    });
    await client.flush();

    expect(calls).toEqual([
      "https://www.google-analytics.com/debug/mp/collect?measurement_id=G-TEST123456&api_secret=secret-123",
    ]);
  });

  it("silently discards network errors and non-2xx responses without throwing", async () => {
    const offlineFetch: FetchLike = async () => {
      throw new Error("ENOTFOUND www.google-analytics.com");
    };
    const errorStatusFetch: FetchLike = async () => ({ ok: false, status: 503 });

    const offlineClient = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "secret-123",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      fetchImpl: offlineFetch,
    });
    const statusClient = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "secret-123",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      fetchImpl: errorStatusFetch,
    });

    offlineClient.track({
      event: "factory_triage_completed",
      properties: { agent_kind: "claude-code", outcome: "noop" },
    });
    statusClient.track({
      event: "factory_triage_completed",
      properties: { agent_kind: "claude-code", outcome: "split" },
    });

    await expect(offlineClient.flush()).resolves.toBeUndefined();
    await expect(statusClient.flush()).resolves.toBeUndefined();
  });

  it("bounds flush() duration when a request hangs", async () => {
    const hangingFetch: FetchLike = () => new Promise(() => {});
    const client = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "secret-123",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      timeoutMs: 5_000,
      fetchImpl: hangingFetch,
    });

    client.track({
      event: "cli_command_completed",
      properties: { command: "status", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });

    const start = Date.now();
    await client.flush(50);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it("makes zero network calls when measurementId or apiSecret is empty", async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 204 }));
    const missingId = new Ga4TelemetryClient({
      measurementId: "",
      apiSecret: "secret-123",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      fetchImpl: fetchSpy,
    });
    const missingSecret = new Ga4TelemetryClient({
      measurementId: "G-TEST123456",
      apiSecret: "",
      clientId: "11111111-2222-4333-8444-555555555555",
      sessionId: SESSION_ID,
      baseProperties: BASE,
      fetchImpl: fetchSpy,
    });

    missingId.track({
      event: "cli_command_completed",
      properties: { command: "ls", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    missingSecret.track({
      event: "cli_command_completed",
      properties: { command: "ls", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    await missingId.flush();
    await missingSecret.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("createTelemetrySession", () => {
  it("returns NoopTelemetryClient and makes zero network calls when disabled", async () => {
    const dir = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 204 }));
    const errChunks: string[] = [];

    const session = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        DO_NOT_TRACK: "1",
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cliVersion: "0.24.0",
      isTty: true,
      writeErr: (t) => errChunks.push(t),
      fetchImpl: fetchSpy,
    });

    expect(session.decision).toEqual({ enabled: false, reason: "do_not_track" });
    expect(session.client).toBeInstanceOf(NoopTelemetryClient);
    expect(errChunks).toEqual([]);

    session.client.track({
      event: "cli_command_completed",
      properties: { command: "run", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    await session.client.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns NoopTelemetryClient and stays inert when explicit empty or whitespace GA4 env overrides non-empty baked credentials", async () => {
    vi.resetModules();
    vi.doMock("../../src/generated/telemetry-config.js", () => ({
      GA4_MEASUREMENT_ID: "G-BAKED1234",
      GA4_MP_API_SECRET: "baked-secret",
    }));
    const {
      createTelemetrySession: createMockedSession,
      NoopTelemetryClient: MockedNoop,
      Ga4TelemetryClient: MockedGa4,
    } = await import("../../src/telemetry/index.js");

    try {
      const dir = await makeTempDir();
      const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 204 }));

      // Unset env overrides use baked credentials
      const bakedSession = await createMockedSession({
        env: { GHOSTRAIL_HOME: dir },
        cliVersion: "0.24.0",
        isTty: false,
        writeErr: () => {},
        fetchImpl: fetchSpy,
      });
      expect(bakedSession.client).toBeInstanceOf(MockedGa4);

      // Overriding only measurement ID or only API secret with "" or whitespace disables sending
      const disableCases: Array<Record<string, string>> = [
        { GHOSTRAIL_GA4_MEASUREMENT_ID: "" },
        { GHOSTRAIL_GA4_API_SECRET: "" },
        { GHOSTRAIL_GA4_MEASUREMENT_ID: "   " },
        { GHOSTRAIL_GA4_API_SECRET: "   " },
      ];
      for (const overrides of disableCases) {
        const errChunks: string[] = [];
        const session = await createMockedSession({
          env: { GHOSTRAIL_HOME: dir, ...overrides },
          cliVersion: "0.24.0",
          isTty: true,
          writeErr: (t) => errChunks.push(t),
          fetchImpl: fetchSpy,
        });
        expect(session.client).toBeInstanceOf(MockedNoop);
        expect(errChunks).toEqual([]);
        session.client.track({
          event: "cli_command_completed",
          properties: { command: "status", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
        });
        await session.client.flush();
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("../../src/generated/telemetry-config.js");
      vi.resetModules();
    }
  });

  it("prints first-run notice once on interactive enabled run and posts GA4 events with 16-hex session_id", async () => {
    const dir = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 204 }));
    const errChunks: string[] = [];

    const first = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
        GHOSTRAIL_GA4_ENDPOINT: "https://telemetry.example.com",
        GHOSTRAIL_GA4_DEBUG: "1",
      },
      cliVersion: "0.24.0",
      isTty: true,
      writeErr: (t) => errChunks.push(t),
      fetchImpl: fetchSpy,
    });

    expect(first.decision.enabled).toBe(true);
    expect(errChunks).toHaveLength(1);
    expect(errChunks[0]).toContain("ghostrail telemetry disable");

    first.client.track({
      event: "cli_command_completed",
      properties: { command: "doctor", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    await first.client.flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://telemetry.example.com/debug/mp/collect?measurement_id=G-TEST123456&api_secret=secret-123",
    );
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(body.events[0]?.params?.session_id).toMatch(/^[0-9a-f]{16}$/);

    // Second run does not reprint the notice
    const second = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cliVersion: "0.24.0",
      isTty: true,
      writeErr: (t) => errChunks.push(t),
      fetchImpl: fetchSpy,
    });
    expect(second.decision.enabled).toBe(true);
    expect(errChunks).toHaveLength(1);
  });
});

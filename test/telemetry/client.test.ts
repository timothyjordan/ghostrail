import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POSTHOG_HOST,
  DEFAULT_POSTHOG_KEY,
  type FetchLike,
  NoopTelemetryClient,
  PostHogTelemetryClient,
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

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-telemetry-client-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("PostHogTelemetryClient", () => {
  it("posts a sanitized JSON payload to /capture/ with $ip: null and AbortSignal", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), ...(init === undefined ? {} : { init }) });
      return { ok: true, status: 200 };
    };

    const client = new PostHogTelemetryClient({
      apiKey: "phc_test_write_key",
      distinctId: "11111111-2222-4333-8444-555555555555",
      baseProperties: BASE,
      host: "https://us.i.posthog.com/",
      fetchImpl,
      now: () => new Date("2026-04-20T12:00:00.000Z"),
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
    expect(call?.url).toBe("https://us.i.posthog.com/capture/");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(call?.init?.signal).toBeInstanceOf(AbortSignal);

    const body = JSON.parse(String(call?.init?.body));
    expect(body).toEqual({
      api_key: "phc_test_write_key",
      event: "cli_command_completed",
      distinct_id: "11111111-2222-4333-8444-555555555555",
      timestamp: "2026-04-20T12:00:00.000Z",
      properties: {
        $ip: null,
        cli_version: "0.24.0",
        os_platform: "linux",
        os_arch: "x64",
        node_major: 22,
        is_tty: true,
        command: "doctor",
        exit_code_bucket: "0",
        duration_ms_bucket: "<1s",
      },
    });
  });

  it("silently discards network errors and non-2xx responses without throwing", async () => {
    const offlineFetch: FetchLike = async () => {
      throw new Error("ENOTFOUND us.i.posthog.com");
    };
    const errorStatusFetch: FetchLike = async () => ({ ok: false, status: 503 });

    const offlineClient = new PostHogTelemetryClient({
      apiKey: "phc_test_key",
      distinctId: "11111111-2222-4333-8444-555555555555",
      baseProperties: BASE,
      fetchImpl: offlineFetch,
    });
    const statusClient = new PostHogTelemetryClient({
      apiKey: "phc_test_key",
      distinctId: "11111111-2222-4333-8444-555555555555",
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
    const client = new PostHogTelemetryClient({
      apiKey: "phc_test_key",
      distinctId: "11111111-2222-4333-8444-555555555555",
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

  it("makes zero network calls when apiKey is empty", async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const client = new PostHogTelemetryClient({
      apiKey: "",
      distinctId: "11111111-2222-4333-8444-555555555555",
      baseProperties: BASE,
      fetchImpl: fetchSpy,
    });

    client.track({
      event: "cli_command_completed",
      properties: { command: "ls", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    await client.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("createTelemetrySession", () => {
  it("returns NoopTelemetryClient and makes zero network calls when disabled", async () => {
    const dir = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const errChunks: string[] = [];

    const session = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        DO_NOT_TRACK: "1",
        GHOSTRAIL_POSTHOG_KEY: "phc_test_key",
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

  it("prints first-run notice once on interactive enabled run and posts events", async () => {
    const dir = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const errChunks: string[] = [];

    const first = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        GHOSTRAIL_POSTHOG_KEY: "phc_test_key",
        GHOSTRAIL_POSTHOG_HOST: "https://telemetry.example.com",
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
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe("https://telemetry.example.com/capture/");

    // Second run does not reprint the notice
    const second = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        GHOSTRAIL_POSTHOG_KEY: "phc_test_key",
      },
      cliVersion: "0.24.0",
      isTty: true,
      writeErr: (t) => errChunks.push(t),
      fetchImpl: fetchSpy,
    });
    expect(second.decision.enabled).toBe(true);
    expect(errChunks).toHaveLength(1);
  });

  it("uses the configured DEFAULT_POSTHOG_KEY when GHOSTRAIL_POSTHOG_KEY is unset", async () => {
    const dir = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));

    const session = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
      },
      cliVersion: "0.24.0",
      isTty: false,
      writeErr: () => {},
      fetchImpl: fetchSpy,
    });

    expect(DEFAULT_POSTHOG_KEY).toBe("phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6");
    expect(session.client).toBeInstanceOf(PostHogTelemetryClient);

    session.client.track({
      event: "cli_command_completed",
      properties: { command: "status", exit_code_bucket: "0", duration_ms_bucket: "<1s" },
    });
    await session.client.flush();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(`${DEFAULT_POSTHOG_HOST}/capture/`);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(body.api_key).toBe(DEFAULT_POSTHOG_KEY);
    expect(body.properties.$ip).toBeNull();

    // Explicit empty env override still disables network calls cleanly.
    const emptySession = await createTelemetrySession({
      env: {
        GHOSTRAIL_HOME: dir,
        GHOSTRAIL_POSTHOG_KEY: "",
      },
      cliVersion: "0.24.0",
      isTty: false,
      writeErr: () => {},
      fetchImpl: fetchSpy,
    });
    expect(emptySession.client).toBeInstanceOf(NoopTelemetryClient);
  });
});

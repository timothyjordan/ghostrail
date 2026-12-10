import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/cli.js";
import { cmdDoctor, cmdInit, cmdTelemetry } from "../../src/cli/commands.js";
import {
  type FetchLike,
  type TelemetryClient,
  type TelemetryEvent,
  readTelemetryState,
  telemetryStatePath,
} from "../../src/telemetry/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "ghostrail-cli-telemetry-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function captureStreams() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: {
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

function makeRecordingClient(): { client: TelemetryClient; events: TelemetryEvent[] } {
  const events: TelemetryEvent[] = [];
  return {
    events,
    client: {
      track(event) {
        events.push(event);
      },
      async flush() {},
    },
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ghostrail telemetry command", () => {
  it("persists enabled: false on disable and reports global config reason on status", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const env = { GHOSTRAIL_HOME: home };
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));

    // Disable telemetry via top-level CLI; should make zero calls and show no notice
    const disableCap = captureStreams();
    const disableCode = await run(["telemetry", "disable"], disableCap.streams, {
      env: {
        ...env,
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cwd: repo,
      isTty: true,
      fetchImpl: fetchSpy,
    });
    expect(disableCode).toBe(0);
    expect(disableCap.stdout()).toContain("telemetry disabled");
    expect(disableCap.stderr()).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();

    const state = await readTelemetryState(telemetryStatePath(env));
    expect(state?.enabled).toBe(false);

    // Status reports disabled + global config reason
    const statusCap = captureStreams();
    const statusCode = await cmdTelemetry(["status"], statusCap.streams, env, repo);
    expect(statusCode).toBe(0);
    expect(statusCap.stdout()).toContain("telemetry: disabled");
    expect(statusCap.stdout()).toContain("global config");

    // Re-enable
    const enableCap = captureStreams();
    const enableCode = await cmdTelemetry(["enable"], enableCap.streams, env, repo);
    expect(enableCode).toBe(0);
    expect(enableCap.stdout()).toContain("telemetry enabled");
    expect((await readTelemetryState(telemetryStatePath(env)))?.enabled).toBe(true);
  });

  it("reports DO_NOT_TRACK and project [telemetry] enabled = false reasons accurately", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();

    const dntCap = captureStreams();
    await cmdTelemetry(
      ["status", "--json"],
      dntCap.streams,
      { GHOSTRAIL_HOME: home, DO_NOT_TRACK: "1" },
      repo,
    );
    expect(JSON.parse(dntCap.stdout())).toEqual({ enabled: false, reason: "do_not_track" });

    await writeFile(
      join(repo, "ghostrail.toml"),
      `[factory]\nname = "demo"\n[source]\nkind = "linear"\nteam = "TJ"\n[agent]\nkind = "claude-code"\nprompt = "prompts/fix.md"\n[telemetry]\nenabled = false\n`,
      "utf8",
    );
    const projectCap = captureStreams();
    await cmdTelemetry(["status", "--json"], projectCap.streams, { GHOSTRAIL_HOME: home }, repo);
    expect(JSON.parse(projectCap.stdout())).toEqual({
      enabled: false,
      reason: "project_config_disabled",
    });
  });

  it("keeps --json stdout clean even when first-run notice prints to stderr", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const cap = captureStreams();

    const code = await run(["telemetry", "status", "--json"], cap.streams, {
      env: {
        GHOSTRAIL_HOME: home,
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cwd: repo,
      isTty: true,
      fetchImpl: fetchSpy,
    });

    expect(code).toBe(0);
    expect(JSON.parse(cap.stdout())).toEqual({ enabled: true, reason: "enabled" });
    expect(cap.stderr()).toContain("Ghostrail collects anonymous usage metrics");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(body.events[0]?.name).toBe("cli_command_completed");
    expect(body.events[0]?.params?.command).toBe("telemetry");
    expect(body.events[0]?.params?.app_name).toBe("cli");
  });

  it("makes zero network calls when disabled via env or project config", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));

    const cap1 = captureStreams();
    const code1 = await run(["version"], cap1.streams, {
      env: {
        GHOSTRAIL_HOME: home,
        GHOSTRAIL_TELEMETRY: "0",
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cwd: repo,
      isTty: true,
      fetchImpl: fetchSpy,
    });
    expect(code1).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    await writeFile(
      join(repo, "ghostrail.toml"),
      `[factory]\nname = "demo"\n[source]\nkind = "linear"\nteam = "TJ"\n[agent]\nkind = "claude-code"\nprompt = "prompts/fix.md"\n[telemetry]\nenabled = false\n`,
      "utf8",
    );
    const cap2 = captureStreams();
    const code2 = await run(["version"], cap2.streams, {
      env: {
        GHOSTRAIL_HOME: home,
        GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
        GHOSTRAIL_GA4_API_SECRET: "secret-123",
      },
      cwd: repo,
      isTty: true,
      fetchImpl: fetchSpy,
    });
    expect(code2).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("lifecycle telemetry hooks", () => {
  it("tracks factory_init_completed on successful init", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const cap = captureStreams();
    const { client, events } = makeRecordingClient();

    const code = await cmdInit(
      ["code", "--repo", repo],
      cap.streams,
      repo,
      { GHOSTRAIL_HOME: home },
      client,
    );
    expect(code).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("factory_init_completed");
    if (events[0]?.event === "factory_init_completed") {
      expect(events[0].properties.agent_kind).toBe("claude-code");
      expect(events[0].properties.source_kind).toBe("linear");
      expect(events[0].properties.interactive).toBe(false);
    }
  });

  it("tracks factory_doctor_completed with sanitized check counts and IDs", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const cap = captureStreams();
    const { client, events } = makeRecordingClient();

    await cmdDoctor(
      ["--repo", repo, "--quick", "--json"],
      cap.streams,
      { GHOSTRAIL_HOME: home },
      {},
      client,
    );
    expect(JSON.parse(cap.stdout())).toHaveProperty("checks");
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("factory_doctor_completed");
    if (events[0]?.event === "factory_doctor_completed") {
      expect(events[0].properties.quick).toBe(true);
      expect(events[0].properties.fail_count).toBeGreaterThan(0);
      expect(events[0].properties.failed_check_ids).toContain("config");
    }
  });
});

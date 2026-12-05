import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/load.js";
import {
  TELEMETRY_NOTICE_TEXT,
  type TelemetryState,
  loadOrCreateTelemetryState,
  maybeShowTelemetryNotice,
  readTelemetryState,
  resolveTelemetryEnabled,
  telemetryStatePath,
  writeTelemetryState,
} from "../../src/telemetry/config.js";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-telemetry-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("resolveTelemetryEnabled", () => {
  it("enables telemetry by default when no opt-out is set", () => {
    expect(resolveTelemetryEnabled({})).toEqual({ enabled: true, reason: "enabled" });
  });

  it("honors DO_NOT_TRACK=1 and DO_NOT_TRACK=true above all other settings", () => {
    const enabledState: TelemetryState = {
      anonymousId: "11111111-2222-4333-8444-555555555555",
      noticeShown: true,
      enabled: true,
    };
    expect(
      resolveTelemetryEnabled({ DO_NOT_TRACK: "1", GHOSTRAIL_TELEMETRY: "1" }, enabledState, {
        enabled: true,
      }),
    ).toEqual({ enabled: false, reason: "do_not_track" });

    expect(resolveTelemetryEnabled({ DO_NOT_TRACK: " TRUE " })).toEqual({
      enabled: false,
      reason: "do_not_track",
    });
  });

  it("honors GHOSTRAIL_TELEMETRY=0, false, off, and no", () => {
    for (const value of ["0", "false", "FALSE", "off", " no "]) {
      expect(resolveTelemetryEnabled({ GHOSTRAIL_TELEMETRY: value })).toEqual({
        enabled: false,
        reason: "env_disabled",
      });
    }
  });

  it("disables telemetry by default in CI unless explicitly opted in via GHOSTRAIL_TELEMETRY=1|true", () => {
    expect(resolveTelemetryEnabled({ CI: "true" })).toEqual({
      enabled: false,
      reason: "ci_default",
    });
    expect(resolveTelemetryEnabled({ CI: "1" })).toEqual({
      enabled: false,
      reason: "ci_default",
    });
    expect(resolveTelemetryEnabled({ CI: "true", GHOSTRAIL_TELEMETRY: "1" })).toEqual({
      enabled: true,
      reason: "enabled",
    });
    expect(resolveTelemetryEnabled({ CI: "1", GHOSTRAIL_TELEMETRY: "true" })).toEqual({
      enabled: true,
      reason: "enabled",
    });
    // DO_NOT_TRACK still beats CI + GHOSTRAIL_TELEMETRY=1
    expect(
      resolveTelemetryEnabled({ DO_NOT_TRACK: "1", CI: "true", GHOSTRAIL_TELEMETRY: "1" }),
    ).toEqual({ enabled: false, reason: "do_not_track" });
  });

  it("honors global config disabled preference before project config", () => {
    expect(
      resolveTelemetryEnabled(
        {},
        {
          anonymousId: "11111111-2222-4333-8444-555555555555",
          noticeShown: true,
          enabled: false,
        },
        { enabled: true },
      ),
    ).toEqual({ enabled: false, reason: "global_config_disabled" });
  });

  it("honors per-repo [telemetry] enabled = false", () => {
    expect(
      resolveTelemetryEnabled(
        {},
        {
          anonymousId: "11111111-2222-4333-8444-555555555555",
          noticeShown: true,
          enabled: true,
        },
        { enabled: false },
      ),
    ).toEqual({ enabled: false, reason: "project_config_disabled" });
  });
});

describe("telemetry.json persistence", () => {
  it("resolves telemetry.json under GHOSTRAIL_HOME or XDG_CONFIG_HOME", () => {
    expect(telemetryStatePath({ GHOSTRAIL_HOME: "/custom/home" }, "/home/u")).toBe(
      "/custom/home/telemetry.json",
    );
    expect(telemetryStatePath({ XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe(
      "/xdg/ghostrail/telemetry.json",
    );
    expect(telemetryStatePath({}, "/home/u")).toBe("/home/u/.config/ghostrail/telemetry.json");
  });

  it("generates a UUID v4 and persists it cleanly", async () => {
    const dir = await makeTempDir();
    const path = join(dir, "telemetry.json");

    expect(await readTelemetryState(path)).toBeUndefined();

    const first = await loadOrCreateTelemetryState(path, { persist: true });
    expect(first.anonymousId).toMatch(UUID_V4_RE);
    expect(first.noticeShown).toBe(false);

    const second = await loadOrCreateTelemetryState(path, { persist: true });
    expect(second).toEqual(first);

    await writeTelemetryState(path, { ...first, enabled: false, noticeShown: true });
    expect(await readTelemetryState(path)).toEqual({
      anonymousId: first.anonymousId,
      noticeShown: true,
      enabled: false,
    });
  });

  it("recovers cleanly from malformed JSON on disk", async () => {
    const dir = await makeTempDir();
    const path = join(dir, "telemetry.json");
    await writeFile(path, "{not valid json", "utf8");

    expect(await readTelemetryState(path)).toBeUndefined();
    const recovered = await loadOrCreateTelemetryState(path, { persist: true });
    expect(recovered.anonymousId).toMatch(UUID_V4_RE);
  });
});

describe("maybeShowTelemetryNotice", () => {
  const baseState: TelemetryState = {
    anonymousId: "11111111-2222-4333-8444-555555555555",
    noticeShown: false,
  };

  it("prints once to stderr on an interactive enabled run and marks noticeShown", () => {
    const errChunks: string[] = [];
    const first = maybeShowTelemetryNotice(
      baseState,
      { enabled: true, reason: "enabled" },
      (t) => errChunks.push(t),
      true,
    );
    expect(first.shown).toBe(true);
    expect(first.nextState.noticeShown).toBe(true);
    expect(errChunks.join("")).toBe(`${TELEMETRY_NOTICE_TEXT}\n`);

    const second = maybeShowTelemetryNotice(
      first.nextState,
      { enabled: true, reason: "enabled" },
      (t) => errChunks.push(t),
      true,
    );
    expect(second.shown).toBe(false);
    expect(errChunks.length).toBe(1);
  });

  it("does not print when disabled or when stderr is not a TTY", () => {
    const errChunks: string[] = [];
    const disabled = maybeShowTelemetryNotice(
      baseState,
      { enabled: false, reason: "do_not_track" },
      (t) => errChunks.push(t),
      true,
    );
    expect(disabled.shown).toBe(false);
    expect(disabled.nextState.noticeShown).toBe(false);

    const nonTty = maybeShowTelemetryNotice(
      baseState,
      { enabled: true, reason: "enabled" },
      (t) => errChunks.push(t),
      false,
    );
    expect(nonTty.shown).toBe(false);
    expect(nonTty.nextState.noticeShown).toBe(false);
    expect(errChunks).toEqual([]);
  });
});

describe("[telemetry] section in ghostrail.toml", () => {
  const minimalConfig = `
[factory]
name = "demo"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"
`;

  it("parses [telemetry] enabled = false", () => {
    const parsed = parseConfig(`${minimalConfig}\n[telemetry]\nenabled = false\n`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.telemetry).toEqual({ enabled: false });
    }
  });

  it("defaults [telemetry].enabled to true when table is present without key", () => {
    const parsed = parseConfig(`${minimalConfig}\n[telemetry]\n`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.telemetry).toEqual({ enabled: true });
    }
  });

  it("rejects non-boolean telemetry.enabled", () => {
    const parsed = parseConfig(`${minimalConfig}\n[telemetry]\nenabled = "no"\n`);
    expect(parsed.ok).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { parseWatchFlags } from "../../src/cli/commands.js";

describe("parseWatchFlags", () => {
  it("returns the 60s default for empty argv", () => {
    expect(parseWatchFlags([])).toEqual({
      intervalMs: 60000,
      intervalLabel: "60s",
    });
  });

  it("leaves maxTicks absent (undefined) by default", () => {
    const result = parseWatchFlags([]);
    expect(result).toBeDefined();
    expect(result?.maxTicks).toBeUndefined();
  });

  it("parses --interval with seconds", () => {
    expect(parseWatchFlags(["--interval", "30s"])).toEqual({
      intervalMs: 30000,
      intervalLabel: "30s",
    });
  });

  it("parses --interval with minutes", () => {
    expect(parseWatchFlags(["--interval", "5m"])).toEqual({
      intervalMs: 300000,
      intervalLabel: "5m",
    });
  });

  it("parses --interval with hours", () => {
    expect(parseWatchFlags(["--interval", "1h"])).toEqual({
      intervalMs: 3600000,
      intervalLabel: "1h",
    });
  });

  it("parses -i shorthand with seconds", () => {
    expect(parseWatchFlags(["-i", "30s"])).toEqual({
      intervalMs: 30000,
      intervalLabel: "30s",
    });
  });

  it("parses -i shorthand with minutes", () => {
    expect(parseWatchFlags(["-i", "5m"])).toEqual({
      intervalMs: 300000,
      intervalLabel: "5m",
    });
  });

  it("parses -i shorthand with hours", () => {
    expect(parseWatchFlags(["-i", "1h"])).toEqual({
      intervalMs: 3600000,
      intervalLabel: "1h",
    });
  });

  it("uses the raw duration string as intervalLabel", () => {
    expect(parseWatchFlags(["--interval", "2h"])?.intervalLabel).toBe("2h");
  });

  it("sets maxTicks to a positive integer", () => {
    expect(parseWatchFlags(["--max-ticks", "4"])).toEqual({
      intervalMs: 60000,
      intervalLabel: "60s",
      maxTicks: 4,
    });
  });

  it.each(["0", "-1", "abc", "2.5"])(
    "ignores a non-positive or non-integer max-ticks value %s",
    (value) => {
      const result = parseWatchFlags(["--max-ticks", value]);
      expect(result).toEqual({ intervalMs: 60000, intervalLabel: "60s" });
      expect(result?.maxTicks).toBeUndefined();
    },
  );

  it.each(["5x", "abc", "", "0s", "-1m"])("returns undefined for malformed interval %s", (dur) => {
    expect(parseWatchFlags(["--interval", dur])).toBeUndefined();
  });

  it("ignores unknown/extra tokens", () => {
    expect(parseWatchFlags(["--interval", "5m", "--bogus", "x", "trailing"])).toEqual({
      intervalMs: 300000,
      intervalLabel: "5m",
    });
  });

  it("ignores a flag missing its value", () => {
    expect(parseWatchFlags(["--interval"])).toEqual({
      intervalMs: 60000,
      intervalLabel: "60s",
    });
  });

  it("ignores a max-ticks flag missing its value", () => {
    const result = parseWatchFlags(["--max-ticks"]);
    expect(result).toEqual({ intervalMs: 60000, intervalLabel: "60s" });
    expect(result?.maxTicks).toBeUndefined();
  });

  it("parses interval and max-ticks together", () => {
    expect(parseWatchFlags(["--interval", "5m", "--max-ticks", "4"])).toEqual({
      intervalMs: 300000,
      intervalLabel: "5m",
      maxTicks: 4,
    });
  });

  it("leaves selfUpdateRestart absent by default", () => {
    const result = parseWatchFlags([]);
    expect(result).toEqual({ intervalMs: 60000, intervalLabel: "60s" });
    expect(result?.selfUpdateRestart).toBeUndefined();
  });

  it("sets selfUpdateRestart to true when --self-update-restart is given", () => {
    expect(parseWatchFlags(["--self-update-restart"])).toEqual({
      intervalMs: 60000,
      intervalLabel: "60s",
      selfUpdateRestart: true,
    });
  });

  it("combines --self-update-restart with --interval and --max-ticks", () => {
    expect(
      parseWatchFlags(["--interval", "5m", "--self-update-restart", "--max-ticks", "4"]),
    ).toEqual({
      intervalMs: 300000,
      intervalLabel: "5m",
      maxTicks: 4,
      selfUpdateRestart: true,
    });
  });
});

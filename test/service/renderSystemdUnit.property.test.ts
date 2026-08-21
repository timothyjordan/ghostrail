import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit } from "../../src/service/unit.js";

/**
 * Properties drawn from the spec's claims about `renderSystemdUnit`:
 * it is deterministic (that is what lets an unchanged unit be recognised),
 * `ExecStart` carries the absolute exec path it was given, `WorkingDirectory`
 * is the repo path written as-is, and `TimeoutStopSec` is the stop timeout it
 * was handed rather than anything derived or defaulted.
 */

const SEG_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ._-".split("");

const segment = fc
  .array(fc.constantFrom(...SEG_CHARS), { minLength: 1, maxLength: 10 })
  .map((cs) => cs.join(""));

/** Absolute paths, including ones with spaces: the spec says those are legal. */
const absPath = fc
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((parts) => `/${parts.join("/")}`);

const interval = fc.constantFrom("30s", "90s", "5m", "15m", "1h", "2h30m");

/** A realistic spec: the shape `start` actually hands the renderer. */
const realisticSpec: fc.Arbitrary<UnitSpec> = fc.record({
  name: fc.string({ minLength: 1, maxLength: 30 }).filter((s) => !/[\r\n]/.test(s)),
  path: absPath,
  exec: absPath,
  interval,
  stopTimeoutSec: fc.integer({ min: 600, max: 604_800 }),
});

/** A hostile spec: anything the type system permits. */
const anySpec: fc.Arbitrary<UnitSpec> = fc.record({
  name: fc.string(),
  path: fc.string(),
  exec: fc.string(),
  interval: fc.string(),
  stopTimeoutSec: fc.integer({ min: -10_000, max: 10_000_000 }),
});

function directive(unit: string, key: string): string | undefined {
  const prefix = `${key}=`;
  for (const raw of unit.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

describe("renderSystemdUnit properties", () => {
  it("never throws, for any spec the type permits", () => {
    fc.assert(
      fc.property(anySpec, (spec) => {
        expect(() => renderSystemdUnit(spec)).not.toThrow();
      }),
    );
  });

  it("always returns a string", () => {
    fc.assert(
      fc.property(anySpec, (spec) => {
        expect(typeof renderSystemdUnit(spec)).toBe("string");
      }),
    );
  });

  it("is deterministic: repeated calls with the same spec render identically", () => {
    fc.assert(
      fc.property(anySpec, (spec) => {
        expect(renderSystemdUnit(spec)).toBe(renderSystemdUnit(spec));
      }),
    );
  });

  it("is deterministic across distinct but structurally equal spec objects", () => {
    fc.assert(
      fc.property(realisticSpec, (spec) => {
        const copy: UnitSpec = {
          stopTimeoutSec: spec.stopTimeoutSec,
          interval: spec.interval,
          exec: spec.exec,
          path: spec.path,
          name: spec.name,
        };
        expect(renderSystemdUnit(copy)).toBe(renderSystemdUnit(spec));
      }),
    );
  });

  it("always contains the exec path it was given, on ExecStart", () => {
    fc.assert(
      fc.property(realisticSpec, (spec) => {
        const unit = renderSystemdUnit(spec);
        expect(unit).toContain(spec.exec);
        expect(directive(unit, "ExecStart")?.startsWith(spec.exec)).toBe(true);
      }),
    );
  });

  it("always contains the stop timeout it was given, on TimeoutStopSec", () => {
    fc.assert(
      fc.property(realisticSpec, (spec) => {
        const value = directive(renderSystemdUnit(spec), "TimeoutStopSec");
        expect(value).toBeDefined();
        expect(String(value)).toMatch(/^\d+s?$/);
        expect(Number(String(value).replace(/s$/, ""))).toBe(spec.stopTimeoutSec);
      }),
    );
  });

  it("always writes the repo path verbatim as WorkingDirectory", () => {
    fc.assert(
      // The spec scopes this to paths without leading or trailing whitespace:
      // systemd trims a directive value, so those cannot be represented at all.
      fc.property(
        realisticSpec.filter((spec) => spec.path.trim() === spec.path),
        (spec) => {
          expect(directive(renderSystemdUnit(spec), "WorkingDirectory")).toBe(spec.path);
        },
      ),
    );
  });

  it("writes an interior space in a path unquoted and unescaped", () => {
    const unit = renderSystemdUnit({
      name: "n",
      path: "/repos/my repo",
      exec: "/usr/bin/ghostrail",
      interval: "5m",
      stopTimeoutSec: 600,
    });
    expect(unit).toContain("WorkingDirectory=/repos/my repo\n");
    expect(unit).not.toContain("my\\ repo");
    expect(unit).not.toContain('"/repos/my repo"');
  });

  it("cannot represent a path with trailing whitespace, as the spec states", () => {
    // The bytes are verbatim, but systemd trims the value it reads back, so the
    // unit will fail to start rather than silently work on the wrong directory.
    const unit = renderSystemdUnit({
      name: "n",
      path: "/repo ",
      exec: "/usr/bin/ghostrail",
      interval: "5m",
      stopTimeoutSec: 600,
    });
    expect(unit).toContain("WorkingDirectory=/repo \n");
    expect(directive(unit, "WorkingDirectory")).toBe("/repo");
  });

  it("always carries every directive the spec enumerates", () => {
    fc.assert(
      fc.property(realisticSpec, (spec) => {
        const unit = renderSystemdUnit(spec);
        for (const key of [
          "Description",
          "WorkingDirectory",
          "ExecStart",
          "Restart",
          "RestartSec",
          "TimeoutStopSec",
          "WantedBy",
        ]) {
          expect(directive(unit, key)).toBeDefined();
        }
        expect(directive(unit, "Restart")).toBe("on-failure");
        expect(directive(unit, "WantedBy")).toBe("default.target");
        expect(unit).toContain("[Install]");
      }),
    );
  });

  it("always runs watch at the interval it was given", () => {
    fc.assert(
      fc.property(realisticSpec, (spec) => {
        const value = directive(renderSystemdUnit(spec), "ExecStart") ?? "";
        expect(value).toContain(`watch --interval ${spec.interval}`);
      }),
    );
  });
});

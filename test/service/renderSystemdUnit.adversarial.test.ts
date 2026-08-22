import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit } from "../../src/service/unit.js";

/**
 * Oracle for the fixed layout, built only from the spec's fenced code block
 * (specs/ghostrail-start.spec.md, "renderSystemdUnit"):
 *
 * [Unit]
 * Description=ghostrail factory (<name>)
 * Documentation=https://github.com/timothyjordan/ghostrail
 *
 * [Service]
 * Type=simple
 * WorkingDirectory=<path>
 * Environment=PATH="<searchPath, % doubled>"
 * ExecStart="<exec>" watch --interval <interval>
 * Restart=on-failure
 * RestartSec=30
 * TimeoutStopSec=<stopTimeoutSec>
 *
 * [Install]
 * WantedBy=default.target
 *
 * `description` defaults to `spec.name` collapsed per the newline/CR rule, so
 * callers testing that rule can pass the already-collapsed value they expect.
 */
function buildExpectedUnit(
  spec: UnitSpec,
  description = spec.name.replace(/[\r\n]+/g, " "),
): string {
  return [
    "[Unit]",
    `Description=ghostrail factory (${description})`,
    "Documentation=https://github.com/timothyjordan/ghostrail",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${spec.path}`,
    `Environment=PATH="${spec.searchPath.replace(/%/g, "%%")}"`,
    `ExecStart="${spec.exec}" watch --interval ${spec.interval}`,
    "Restart=on-failure",
    "RestartSec=30",
    `TimeoutStopSec=${spec.stopTimeoutSec}`,
    "",
    "[Install]",
    "WantedBy=default.target",
  ].join("\n");
}

// The spec pins section order and blank lines, not the presence/absence of a
// trailing newline on the whole file (never stated). Strip only a trailing
// run of newlines before comparing so that detail doesn't fail the test
// either way.
function stripTrailingNewlines(output: string): string {
  return output.replace(/\n+$/, "");
}

const baseSpec: UnitSpec = {
  name: "example-ghostrail",
  repo: "github.com/example/example",
  path: "/home/user/repos/example",
  exec: "/usr/local/bin/ghostrail",
  interval: "5m",
  stopTimeoutSec: 900,
  searchPath: "/usr/local/bin:/usr/bin:/bin",
};

describe("renderSystemdUnit: the fixed layout", () => {
  it("renders every section, in order, including Documentation and Type=simple", () => {
    const output = stripTrailingNewlines(renderSystemdUnit(baseSpec));
    expect(output).toBe(buildExpectedUnit(baseSpec));
  });

  it("renders identically on repeated calls with the same spec (deterministic)", () => {
    const first = renderSystemdUnit(baseSpec);
    const second = renderSystemdUnit(baseSpec);
    const third = renderSystemdUnit({ ...baseSpec });
    expect(second).toBe(first);
    expect(third).toBe(first);
  });
});

describe("renderSystemdUnit: WorkingDirectory is verbatim and unquoted", () => {
  it("preserves an interior space in the path, unquoted", () => {
    const spec: UnitSpec = { ...baseSpec, path: "/home/user/my repo/example" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("WorkingDirectory=/home/user/my repo/example");
  });

  it("leaves WorkingDirectory unquoted even when ExecStart (same render) is quoted", () => {
    const spec: UnitSpec = {
      ...baseSpec,
      path: "/home/user/my repo/example",
      exec: "/usr/local/my bin/ghostrail",
    };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("WorkingDirectory=/home/user/my repo/example");
    expect(output).toContain('ExecStart="/usr/local/my bin/ghostrail" watch --interval 5m');
  });
});

describe("renderSystemdUnit: ExecStart quotes only the exec path", () => {
  it("quotes an exec path containing a space, leaving the interval bare", () => {
    const spec: UnitSpec = { ...baseSpec, exec: "/usr/local/my bin/ghostrail" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain('ExecStart="/usr/local/my bin/ghostrail" watch --interval 5m');
  });

  it("never quotes the interval, even when the interval string itself contains a space", () => {
    const spec: UnitSpec = { ...baseSpec, interval: "5 minutes" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain('ExecStart="/usr/local/bin/ghostrail" watch --interval 5 minutes');
  });
});

describe("renderSystemdUnit: newline/CR in the display name flattens to a space", () => {
  it("flattens a single newline to a space", () => {
    const spec: UnitSpec = { ...baseSpec, name: "foo\nbar" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec, "foo bar"));
  });

  it("flattens a single carriage return to a space", () => {
    const spec: UnitSpec = { ...baseSpec, name: "foo\rbar" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec, "foo bar"));
  });

  it("collapses a CRLF pair to a SINGLE space, not two", () => {
    const spec: UnitSpec = { ...baseSpec, name: "foo\r\nbar" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec, "foo bar"));
  });

  it("collapses a run of several newlines to a single space", () => {
    const spec: UnitSpec = { ...baseSpec, name: "foo\n\n\nbar" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec, "foo bar"));
  });

  it("collapses a run mixing CR and LF (two CRLF pairs plus a stray CR) to a single space", () => {
    const spec: UnitSpec = { ...baseSpec, name: "foo\r\n\r\n\rbar" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec, "foo bar"));
  });

  it("keeps Description on one line and injects no extra directives for a name that looks like unit syntax", () => {
    const spec: UnitSpec = { ...baseSpec, name: "evil\n\n[Service]\nExecStart=/bin/rm -rf /" };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    const expectedDescription = "evil [Service] ExecStart=/bin/rm -rf /";
    expect(output).toBe(buildExpectedUnit(spec, expectedDescription));
    // The real ExecStart, for the real exec/interval, still appears exactly
    // once, untouched by the attempted injection.
    const execStartOccurrences =
      output.split('ExecStart="/usr/local/bin/ghostrail" watch --interval 5m').length - 1;
    expect(execStartOccurrences).toBe(1);
  });
});

describe("renderSystemdUnit: stopTimeoutSec is interpolated exactly as given", () => {
  it("passes NaN through unchanged, without revalidating it", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: Number.NaN };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=NaN");
  });

  it("passes a negative value through unchanged", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: -300 };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=-300");
  });

  it("passes a fractional value through unchanged (no rounding here)", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: 12.75 };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=12.75");
  });

  it("passes Infinity through unchanged", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: Number.POSITIVE_INFINITY };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=Infinity");
  });

  it("passes -Infinity through unchanged", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: Number.NEGATIVE_INFINITY };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=-Infinity");
  });

  it("passes zero through unchanged, below the 600s floor that only stopTimeoutSeconds enforces", () => {
    const spec: UnitSpec = { ...baseSpec, stopTimeoutSec: 0 };
    const output = stripTrailingNewlines(renderSystemdUnit(spec));
    expect(output).toBe(buildExpectedUnit(spec));
    expect(output).toContain("TimeoutStopSec=0");
  });
});

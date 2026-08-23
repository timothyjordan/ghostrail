import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type UnitSpec, renderSystemdUnit } from "../../src/service/unit.js";

// --- Generators -------------------------------------------------------
//
// Scoped to what the spec pins, per specs/ghostrail-start.spec.md
// ("renderSystemdUnit"). Explicitly out of scope, and so excluded from every
// generator below (never generated, not even as a skipped case): a quote in
// the exec path, and leading/trailing whitespace in path or exec.

const printableChar = fc.integer({ min: 0x20, max: 0x7e }).map((n) => String.fromCharCode(n));
const printableNonSpaceChar = fc
  .integer({ min: 0x21, max: 0x7e })
  .map((n) => String.fromCharCode(n));
const printableNonQuoteChar = printableChar.filter((c) => c !== '"');
const printableNonSpaceNonQuoteChar = printableNonSpaceChar.filter((c) => c !== '"');

// A path: printable, no leading/trailing whitespace (out of scope), interior
// spaces allowed. No newlines: the spec only defines newline handling for the
// display name.
const pathArb = fc
  .tuple(printableNonSpaceChar, fc.array(printableChar, { maxLength: 20 }), printableNonSpaceChar)
  .map(([first, middle, last]) => `${first}${middle.join("")}${last}`);

// An exec path: like a path, but never containing a quote (out of scope).
const execArb = fc
  .tuple(
    printableNonSpaceNonQuoteChar,
    fc.array(printableNonQuoteChar, { maxLength: 20 }),
    printableNonSpaceNonQuoteChar,
  )
  .map(([first, middle, last]) => `${first}${middle.join("")}${last}`);

const intervalArb = fc
  .array(printableChar, { minLength: 1, maxLength: 12 })
  .map((cs) => cs.join(""));

// A display name: mostly printable characters, occasionally a lone \n or \r,
// so runs of them (including CRLF pairs, and runs touching the start/end)
// come up under fuzzing.
const nameCharArb = fc.oneof(
  { weight: 8, arbitrary: printableChar },
  { weight: 1, arbitrary: fc.constant("\n") },
  { weight: 1, arbitrary: fc.constant("\r") },
);
const nameArb = fc.array(nameCharArb, { minLength: 1, maxLength: 40 }).map((cs) => cs.join(""));

// stopTimeoutSec: the renderer interpolates it exactly as given, including
// values stopTimeoutSeconds would never itself produce.
const numberArb = fc.oneof(
  fc.integer({ min: -100_000, max: 100_000 }),
  fc.constantFrom(
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    0,
    -0,
    0.5,
    -0.5,
    600,
    899.9,
    12345.6789,
    -1,
  ),
);

// searchPath: interpolated as given apart from the % doubling, so the
// arbitrary includes a specifier-looking entry as well as plain ones.
const searchPathArb = fc.constantFrom(
  "/usr/local/bin:/usr/bin:/bin",
  "/home/user/.local/bin:/usr/bin",
  "/home/user/my tools/bin:/usr/bin",
  "/opt/100%/bin:/usr/bin",
  "/srv/%h/bin",
);

const repoArb = fc.constantFrom(
  "github.com/acme/widgets",
  "github.com/acme/other",
  "gitlab.com/group/sub/repo",
  "local:/home/user/repos/example",
);

const specArb: fc.Arbitrary<UnitSpec> = fc.record({
  name: nameArb,
  repo: repoArb,
  path: pathArb,
  exec: execArb,
  interval: intervalArb,
  stopTimeoutSec: numberArb,
  searchPath: searchPathArb,
});

// --- Model (built only from the spec's fenced code block) -------------

function collapseNewlines(name: string): string {
  return name.replace(/[\r\n]+/g, " ");
}

function buildExpectedUnit(spec: UnitSpec): string {
  return [
    "[Unit]",
    `Description=ghostrail factory (${collapseNewlines(spec.name)})`,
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

function stripTrailingNewlines(output: string): string {
  return output.replace(/\n+$/, "");
}

// --- Properties ---------------------------------------------------------

describe("renderSystemdUnit property: full layout matches the spec's model", () => {
  it("renders the fixed layout exactly, for any in-scope spec, with newline/CR runs in the name collapsed to one space", () => {
    fc.assert(
      fc.property(specArb, (spec) => {
        const actual = stripTrailingNewlines(renderSystemdUnit(spec));
        expect(actual).toBe(buildExpectedUnit(spec));
      }),
    );
  });
});

describe("renderSystemdUnit property: WorkingDirectory is verbatim and unquoted", () => {
  it("writes WorkingDirectory as the exact path, no quotes, regardless of interior spaces", () => {
    fc.assert(
      fc.property(
        pathArb,
        execArb,
        intervalArb,
        numberArb,
        nameArb,
        (path, exec, interval, stopTimeoutSec, name) => {
          const spec: UnitSpec = {
            name,
            repo: "github.com/acme/widgets",
            path,
            exec,
            interval,
            stopTimeoutSec,
            searchPath: "/usr/bin",
          };
          const output = renderSystemdUnit(spec);
          expect(output).toContain(`\nWorkingDirectory=${path}\n`);
        },
      ),
    );
  });
});

describe("renderSystemdUnit property: ExecStart quotes only the exec path", () => {
  it("quotes exactly the exec path and never the interval", () => {
    fc.assert(
      fc.property(
        pathArb,
        execArb,
        intervalArb,
        numberArb,
        nameArb,
        (path, exec, interval, stopTimeoutSec, name) => {
          const spec: UnitSpec = {
            name,
            repo: "github.com/acme/widgets",
            path,
            exec,
            interval,
            stopTimeoutSec,
            searchPath: "/usr/bin",
          };
          const output = renderSystemdUnit(spec);
          expect(output).toContain(`\nExecStart="${exec}" watch --interval ${interval}\n`);
        },
      ),
    );
  });
});

describe("renderSystemdUnit property: stopTimeoutSec passes through untouched", () => {
  it("interpolates stopTimeoutSec exactly as given, never re-validated (NaN, negative, fractional, infinite all pass)", () => {
    fc.assert(
      fc.property(
        numberArb,
        pathArb,
        execArb,
        intervalArb,
        nameArb,
        (stopTimeoutSec, path, exec, interval, name) => {
          const spec: UnitSpec = {
            name,
            repo: "github.com/acme/widgets",
            path,
            exec,
            interval,
            stopTimeoutSec,
            searchPath: "/usr/bin",
          };
          const output = renderSystemdUnit(spec);
          expect(output).toContain(`\nTimeoutStopSec=${stopTimeoutSec}\n`);
        },
      ),
    );
  });
});

describe("renderSystemdUnit property: determinism", () => {
  it("renders identically for the same spec on repeated calls, and for a structurally-equal fresh object", () => {
    fc.assert(
      fc.property(specArb, (spec) => {
        const first = renderSystemdUnit(spec);
        const second = renderSystemdUnit(spec);
        const third = renderSystemdUnit({ ...spec });
        expect(second).toBe(first);
        expect(third).toBe(first);
      }),
    );
  });
});

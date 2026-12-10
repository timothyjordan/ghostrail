import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { renderDashboardUnit } from "../../src/service/unit.js";

/**
 * Spec: specs/unit-provenance-and-bind.spec.md, section `renderDashboardUnit`.
 *
 * Property coverage for the promises that hold across a whole input space,
 * not just picked examples:
 * - A non-blank token (any character set, minus quote/backslash/newline,
 *   which the CLI refuses before this renderer ever sees them) is written
 *   faithfully into `Environment=GHOSTRAIL_BOARD_TOKEN="<token>"`, untrimmed,
 *   and never appears on the ExecStart line.
 * - A blank/whitespace-only token (or omitted) always omits the Environment
 *   line, regardless of allowNoToken.
 * - `--no-token` appears iff allowNoToken is set and no usable token was
 *   given, independent of bind.
 * - Rendering is deterministic.
 * - Layout is fixed regardless of inputs: [Unit] < [Service] < [Install],
 *   exact Description, RestartSec=10 inside [Service].
 *
 * fast-check v4.9.0 has no fc.stringOf, so strings are built from
 * fc.array(charArb).map(cs => cs.join('')).
 */

// Printable ASCII (space through tilde) minus the double quote and backslash:
// the CLI refuses tokens containing a quote, backslash, or newline before
// this renderer is ever called, so those never appear in a real token here.
const tokenCharArb = fc
  .integer({ min: 0x20, max: 0x7e })
  .filter((code) => code !== 0x22 && code !== 0x5c)
  .map((code) => String.fromCharCode(code));

const nonWhitespaceTokenCharArb = tokenCharArb.filter((c) => c !== " ");

const whitespaceCharArb = fc.constantFrom(" ", "\t");

// A token guaranteed to contain at least one non-whitespace character.
const nonBlankTokenArb = fc
  .tuple(
    fc.array(tokenCharArb, { maxLength: 8 }),
    nonWhitespaceTokenCharArb,
    fc.array(tokenCharArb, { maxLength: 8 }),
  )
  .map(([pre, core, post]) => pre.join("") + core + post.join(""));

// A token that is entirely whitespace (including the empty string).
const blankTokenArb = fc.array(whitespaceCharArb, { maxLength: 8 }).map((cs) => cs.join(""));

const execPathArb = fc
  .array(
    fc
      .integer({ min: 0x20, max: 0x7e })
      .filter((code) => code !== 0x22 && code !== 0x5c)
      .map((code) => String.fromCharCode(code)),
    { minLength: 1, maxLength: 20 },
  )
  .map((cs) => `/opt/ghostrail/${cs.join("")}`);

const portArb = fc.integer({ min: 1, max: 65535 });

const bindArb = fc.constantFrom("127.0.0.1", "0.0.0.0", "::1", "::", "192.168.1.5");

function findExecStartLine(unit: string): string {
  const line = unit.split("\n").find((l) => l.startsWith("ExecStart="));
  expect(line).toBeDefined();
  return line as string;
}

describe("renderDashboardUnit property: non-blank token is written faithfully", () => {
  it("writes Environment=GHOSTRAIL_BOARD_TOKEN with the exact untrimmed token, quoted, with % doubled for systemd", () => {
    fc.assert(
      fc.property(execPathArb, portArb, bindArb, nonBlankTokenArb, (exec, port, bind, token) => {
        const unit = renderDashboardUnit(exec, port, bind, token);
        const escaped = token.replace(/%/g, "%%");
        expect(unit).toContain(`Environment=GHOSTRAIL_BOARD_TOKEN="${escaped}"`);
      }),
    );
  });

  it("never places a non-blank token as an ExecStart argument: the ExecStart line is unchanged from the no-token render", () => {
    fc.assert(
      fc.property(execPathArb, portArb, bindArb, nonBlankTokenArb, (exec, port, bind, token) => {
        const withToken = renderDashboardUnit(exec, port, bind, token);
        const withoutToken = renderDashboardUnit(exec, port, bind, undefined);
        const execLineWithToken = findExecStartLine(withToken);
        const execLineWithoutToken = findExecStartLine(withoutToken);
        expect(execLineWithToken).toBe(execLineWithoutToken);
      }),
    );
  });

  it("never writes --no-token when a usable token is given, regardless of allowNoToken", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        nonBlankTokenArb,
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const unit = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          expect(unit).not.toContain("--no-token");
        },
      ),
    );
  });
});

describe("renderDashboardUnit property: blank token is treated as omitted", () => {
  it("never writes an Environment= line for a blank token, regardless of allowNoToken", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        blankTokenArb,
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const unit = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          expect(unit).not.toContain("Environment=");
        },
      ),
    );
  });

  it("writes --no-token for a blank token exactly when allowNoToken is set", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        blankTokenArb,
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const unit = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          expect(unit.includes("--no-token")).toBe(allowNoToken);
        },
      ),
    );
  });
});

describe("renderDashboardUnit property: --no-token is independent of bind", () => {
  it("agrees across different bind values for the same token/allowNoToken", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        blankTokenArb,
        fc.boolean(),
        (exec, port, token, allowNoToken) => {
          const a = renderDashboardUnit(exec, port, "127.0.0.1", token, allowNoToken);
          const b = renderDashboardUnit(exec, port, "0.0.0.0", token, allowNoToken);
          expect(a.includes("--no-token")).toBe(b.includes("--no-token"));
        },
      ),
    );
  });
});

describe("renderDashboardUnit property: determinism", () => {
  it("renders identically for the same inputs", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        fc.option(nonBlankTokenArb, { nil: undefined }),
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const a = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          const b = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          expect(a).toBe(b);
        },
      ),
    );
  });
});

describe("renderDashboardUnit property: fixed layout", () => {
  it("always orders [Unit] < [Service] < [Install], with exact Description and RestartSec=10", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        fc.option(nonBlankTokenArb, { nil: undefined }),
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const unit = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          const unitIdx = unit.indexOf("[Unit]");
          const serviceIdx = unit.indexOf("[Service]");
          const installIdx = unit.indexOf("[Install]");
          expect(unitIdx).toBeGreaterThanOrEqual(0);
          expect(serviceIdx).toBeGreaterThan(unitIdx);
          expect(installIdx).toBeGreaterThan(serviceIdx);
          expect(unit).toMatch(/^Description=ghostrail dashboard \(all ghostrails\)$/m);
          expect(unit).toMatch(/^RestartSec=10$/m);
        },
      ),
    );
  });

  it("always quotes the exec path in ExecStart", () => {
    fc.assert(
      fc.property(
        execPathArb,
        portArb,
        bindArb,
        fc.option(nonBlankTokenArb, { nil: undefined }),
        fc.boolean(),
        (exec, port, bind, token, allowNoToken) => {
          const unit = renderDashboardUnit(exec, port, bind, token, allowNoToken);
          const execLine = findExecStartLine(unit);
          expect(execLine).toContain(`"${exec}"`);
        },
      ),
    );
  });
});

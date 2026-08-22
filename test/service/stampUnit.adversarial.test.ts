import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { stampUnit } from "../../src/service/unit.js";

/**
 * Oracle: specs/unit-provenance-and-bind.spec.md, "## `stampUnit`", plus the
 * doc comment on the exported function in the facade:
 *
 * - Prefixes the body with `# ghostrail:generated <sha256 of the body>` and a
 *   newline. The marker is the first line.
 * - The marker is EXCLUDED from its own hash: the hash covers only `body`,
 *   never the marker text or the full stamped output. ("which is what makes
 *   the hash checkable")
 * - Deterministic: the same body always stamps identically.
 *
 * The hash's textual form (lowercase hex, 64 characters, sha256 of the UTF-8
 * bytes) is not restated in this section, but it is pinned for the sibling
 * provenance hash in the same codebase: specs/template-provenance.spec.md,
 * "## `hashContent`" says "Returns the sha256 of the UTF-8 bytes of
 * `content`, lowercase hex, 64 characters." `stampUnit`'s marker embeds the
 * same kind of provenance hash (see the "Installing a unit" section of this
 * same spec, which treats stampUnit's marker and a manifest's sha256 as the
 * same mechanism), so that convention is used as the oracle here rather than
 * guessed from the implementation.
 */

const MARKER_PREFIX = "# ghostrail:generated ";

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/**
 * Splits stamped output into its first line (the marker) and everything
 * after the first newline (meant to be the untouched body). Guards indexed
 * access per noUncheckedIndexedAccess; a stamped value from a spec-compliant
 * stampUnit always contains at least one newline, but this helper does not
 * assume that.
 */
function splitStamped(stamped: string): { markerLine: string; rest: string } {
  const newlineIndex = stamped.indexOf("\n");
  if (newlineIndex === -1) {
    return { markerLine: stamped, rest: "" };
  }
  return {
    markerLine: stamped.slice(0, newlineIndex),
    rest: stamped.slice(newlineIndex + 1),
  };
}

describe("stampUnit: marker format", () => {
  it("prefixes the body with the marker line and a newline, body untouched after it", () => {
    const body = "[Unit]\nDescription=demo\n";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("puts the marker as the first line", () => {
    const body = "line one\nline two\n";
    const { markerLine } = splitStamped(stampUnit(body));

    expect(markerLine.startsWith(MARKER_PREFIX)).toBe(true);
  });

  it("everything after the first newline is the original body, unchanged", () => {
    const body = "a\nb\nc";
    const { rest } = splitStamped(stampUnit(body));

    expect(rest).toBe(body);
  });

  it("the hash in the marker is the sha256 of the body alone, not of the stamped output", () => {
    const body = "Environment=GHOSTRAIL_BOARD_TOKEN=abc\n";
    const stamped = stampUnit(body);
    const { markerLine } = splitStamped(stamped);
    const embeddedHash = markerLine.slice(MARKER_PREFIX.length);

    expect(embeddedHash).toBe(sha256Hex(body));
    // "excluded from its own hash": the embedded value is not the hash of the
    // full stamped text (marker + newline + body) either.
    expect(embeddedHash).not.toBe(sha256Hex(stamped));
  });

  it("the embedded hash is a 64-character lowercase hex string", () => {
    const { markerLine } = splitStamped(stampUnit("anything"));
    const embeddedHash = markerLine.slice(MARKER_PREFIX.length);

    expect(embeddedHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stamps the empty body", () => {
    const body = "";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a body with no trailing newline", () => {
    const body = "[Service]\nExecStart=/usr/bin/ghostrail start";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a body whose own first line already looks like a marker, without special-casing it", () => {
    const body = "# ghostrail:generated deadbeef\nreal content";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a body containing CRLF line endings verbatim", () => {
    const body = "[Unit]\r\nDescription=demo\r\n";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a body containing multi-byte unicode content", () => {
    const body = "Description=ghostrail 👻 dashboard (中文)\n";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a body that is only whitespace", () => {
    const body = "   \n\t\n";
    const expected = `${MARKER_PREFIX}${sha256Hex(body)}\n${body}`;

    expect(stampUnit(body)).toBe(expected);
  });

  it("stamps a long body without truncating it", () => {
    const body = "X".repeat(50_000);
    const stamped = stampUnit(body);
    const { rest } = splitStamped(stamped);

    expect(rest).toBe(body);
    expect(rest.length).toBe(body.length);
  });
});

describe("stampUnit: determinism", () => {
  it("stamps the same body identically every time", () => {
    const body = "[Install]\nWantedBy=default.target\n";

    expect(stampUnit(body)).toBe(stampUnit(body));
  });

  it("produces different stamped output for different bodies", () => {
    // sha256 collisions are out of scope for this codebase's provenance
    // hashing (see specs/template-provenance.spec.md, "## `hashContent`"),
    // and two distinct short bodies below are certain not to collide.
    const a = stampUnit("body A");
    const b = stampUnit("body B");

    expect(a).not.toBe(b);
  });
});

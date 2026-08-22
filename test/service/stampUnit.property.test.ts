import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stampUnit } from "../../src/service/unit.js";

/**
 * Oracle: specs/unit-provenance-and-bind.spec.md, "## `stampUnit`":
 *
 * - Prefixes the body with `# ghostrail:generated <sha256 of the body>` and a
 *   newline. The marker is the first line.
 * - The marker is excluded from its own hash: the hash covers only `body`.
 * - Deterministic: the same body always stamps identically.
 *
 * Hash format follows the sibling provenance hash pinned in
 * specs/template-provenance.spec.md, "## `hashContent`": sha256 of the UTF-8
 * bytes, lowercase hex, 64 characters, with collisions treated as out of
 * scope for distinctness properties.
 */

const MARKER_PREFIX = "# ghostrail:generated ";

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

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

describe("stampUnit: properties", () => {
  it("never throws for any string body", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        expect(() => stampUnit(body)).not.toThrow();
      }),
    );
  });

  it("always begins with the marker prefix, as the first line", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const { markerLine } = splitStamped(stampUnit(body));
        expect(markerLine.startsWith(MARKER_PREFIX)).toBe(true);
      }),
    );
  });

  it("embeds exactly the sha256 hex of the body, never of the stamped output", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const stamped = stampUnit(body);
        const { markerLine } = splitStamped(stamped);
        const embeddedHash = markerLine.slice(MARKER_PREFIX.length);

        expect(embeddedHash).toBe(sha256Hex(body));
      }),
    );
  });

  it("leaves the body byte-for-byte intact after the first newline", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const { rest } = splitStamped(stampUnit(body));
        expect(rest).toBe(body);
      }),
    );
  });

  it("the embedded hash is always 64 lowercase hex characters", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const { markerLine } = splitStamped(stampUnit(body));
        const embeddedHash = markerLine.slice(MARKER_PREFIX.length);
        expect(embeddedHash).toMatch(/^[0-9a-f]{64}$/);
      }),
    );
  });

  it("is deterministic: stamping the same body twice yields identical output", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        expect(stampUnit(body)).toBe(stampUnit(body));
      }),
    );
  });

  it("stamped length equals prefix + 64-char hash + newline + body length", () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const stamped = stampUnit(body);
        expect(stamped.length).toBe(MARKER_PREFIX.length + 64 + 1 + body.length);
      }),
    );
  });

  it("distinct bodies stamp to distinct output (sha256 collisions are out of scope)", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        fc.pre(a !== b);
        expect(stampUnit(a)).not.toBe(stampUnit(b));
      }),
    );
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseWatchUpdate } from "../../src/dashboard/routes.js";

/**
 * Oracle: specs/cross-ghostrail-dashboard.spec.md, section `parseWatchUpdate`.
 *
 *   "Parses the write body: JSON with a string `path` and a boolean `watch`.
 *    Returns `undefined` for anything else ... unparseable JSON, a non-object,
 *    a missing or non-string `path`, a missing or non-boolean `watch`. An empty
 *    `path` is rejected too ... Never throws. Deterministic."
 *
 * Restated as properties: the function is total over strings, its non-undefined
 * output is always a non-empty string path plus a boolean watch, and every body
 * that JSON-decodes to something outside that shape is rejected.
 */

/** Any string at all, including one that is nowhere near JSON. */
const anyBody = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc.jsonValue().map((v) => JSON.stringify(v)),
);

/** A path the spec calls valid: any non-empty string. */
const validPath = fc.oneof(
  fc.string({ minLength: 1 }),
  fc.string({ minLength: 1, unit: "grapheme" }),
  fc.constantFrom(" ", "/", ".", "..", "\n", "\t", "0", "false", "null"),
);

/** True when a decoded JSON value is the shape the spec accepts. */
function isAcceptedShape(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.path === "string" && record.path.length > 0 && typeof record.watch === "boolean"
  );
}

describe("parseWatchUpdate: total, never throws", () => {
  it("returns rather than throwing for every string", () => {
    fc.assert(
      fc.property(anyBody, (body) => {
        expect(() => parseWatchUpdate(body)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });
});

describe("parseWatchUpdate: the shape of what comes back", () => {
  it("returns undefined or a non-empty string path with a boolean watch", () => {
    fc.assert(
      fc.property(anyBody, (body) => {
        const parsed = parseWatchUpdate(body);
        if (parsed === undefined) return;
        expect(parsed).toBeTypeOf("object");
        expect(parsed).not.toBeNull();
        expect(typeof parsed.path).toBe("string");
        expect(parsed.path.length).toBeGreaterThan(0);
        expect(typeof parsed.watch).toBe("boolean");
      }),
      { numRuns: 500 },
    );
  });

  it("never invents a path or a watch that the body did not carry", () => {
    fc.assert(
      fc.property(anyBody, (body) => {
        const parsed = parseWatchUpdate(body);
        if (parsed === undefined) return;
        const decoded = JSON.parse(body) as Record<string, unknown>;
        expect(parsed.path).toBe(decoded.path);
        expect(parsed.watch).toBe(decoded.watch);
      }),
      { numRuns: 500 },
    );
  });
});

describe("parseWatchUpdate: round-trip", () => {
  it("accepts anything it could have produced, with both fields intact", () => {
    fc.assert(
      fc.property(validPath, fc.boolean(), (path, watch) => {
        const parsed = parseWatchUpdate(JSON.stringify({ path, watch }));
        expect(parsed).toEqual({ path, watch });
      }),
      { numRuns: 500 },
    );
  });

  it("does not care about JSON whitespace or key order", () => {
    fc.assert(
      fc.property(validPath, fc.boolean(), (path, watch) => {
        const compact = parseWatchUpdate(JSON.stringify({ path, watch }));
        const indented = parseWatchUpdate(JSON.stringify({ path, watch }, null, 2));
        const reordered = parseWatchUpdate(JSON.stringify({ watch, path }));
        expect(indented).toEqual(compact);
        expect(reordered).toEqual(compact);
      }),
      { numRuns: 300 },
    );
  });
});

describe("parseWatchUpdate: everything outside the shape is undefined", () => {
  it("rejects every JSON value that is not an object with the two fields", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        fc.pre(!isAcceptedShape(value));
        expect(parseWatchUpdate(JSON.stringify(value))).toBeUndefined();
      }),
      { numRuns: 500 },
    );
  });

  it("rejects an empty path whatever the watch flag is", () => {
    fc.assert(
      fc.property(fc.boolean(), (watch) => {
        expect(parseWatchUpdate(JSON.stringify({ path: "", watch }))).toBeUndefined();
      }),
      { numRuns: 2 },
    );
  });

  it("rejects a non-boolean watch even when the path is fine", () => {
    const notBoolean = fc.jsonValue().filter((v) => typeof v !== "boolean" && v !== undefined);
    fc.assert(
      fc.property(validPath, notBoolean, (path, watch) => {
        expect(parseWatchUpdate(JSON.stringify({ path, watch }))).toBeUndefined();
      }),
      { numRuns: 300 },
    );
  });

  it("rejects a non-string path even when the watch flag is fine", () => {
    const notString = fc.jsonValue().filter((v) => typeof v !== "string" && v !== undefined);
    fc.assert(
      fc.property(notString, fc.boolean(), (path, watch) => {
        expect(parseWatchUpdate(JSON.stringify({ path, watch }))).toBeUndefined();
      }),
      { numRuns: 300 },
    );
  });
});

describe("parseWatchUpdate: deterministic", () => {
  it("returns an equal result for the same body every time", () => {
    fc.assert(
      fc.property(anyBody, (body) => {
        expect(parseWatchUpdate(body)).toEqual(parseWatchUpdate(body));
      }),
      { numRuns: 500 },
    );
  });

  it("is unaffected by callers mutating an earlier result", () => {
    fc.assert(
      fc.property(validPath, fc.boolean(), (path, watch) => {
        const body = JSON.stringify({ path, watch });
        const first = parseWatchUpdate(body);
        if (first !== undefined) {
          first.path = "tampered";
          first.watch = !first.watch;
        }
        expect(parseWatchUpdate(body)).toEqual({ path, watch });
      }),
      { numRuns: 200 },
    );
  });
});

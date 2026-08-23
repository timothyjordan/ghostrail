import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDetailQuery } from "../../src/dashboard/routes.js";

/**
 * Oracle: .testbotpro/specs/parseDetailQuery.md
 *
 * "Read the ghostrail selector and one other required parameter out of a
 * detail request's query string. Undefined when either is missing or empty."
 *
 * Acceptance criteria:
 * - non-empty `path` + non-empty value under the requested key (`run` or
 *   `hash`) -> `{ path, value }` carrying those two strings unchanged.
 * - undefined when `path` is absent, and when the requested key is absent.
 * - undefined when `path` is present but empty, and when the requested key is
 *   present but empty.
 *
 * Must:
 * - read the FIRST value for a repeated parameter.
 * - pass both values through byte for byte (spaces, non-ASCII, URL-meaningful
 *   characters once decoded).
 * - be total: a result or undefined for any `URLSearchParams` and either key,
 *   never throw.
 * - be pure: must not mutate the params it is given.
 *
 * Must not:
 * - substitute a default or an empty string for a missing parameter.
 * - care about any other parameter in the query string (`token` and friends).
 * - validate the shape of the value it returns.
 */

const SEED = 42;
const RUNS = 100;

const KEYS = ["run", "hash"] as const;
type DetailKey = (typeof KEYS)[number];

/** Either key the function accepts. */
const keyArb: fc.Arbitrary<DetailKey> = fc.constantFrom(...KEYS);

/**
 * Text that survives the USVString conversion `URLSearchParams` performs, so a
 * failure is about the unit and not about lone surrogates.
 */
const anyText = (): fc.Arbitrary<string> => fc.string({ unit: "grapheme" });
const nonEmptyText = (): fc.Arbitrary<string> => fc.string({ unit: "grapheme", minLength: 1 });

/** Characters that mean something in a URL, plus spaces and non-ASCII. */
const spicyChunk = fc.constantFrom(
  " ",
  "  ",
  "/",
  "//",
  "?",
  "#",
  "&",
  "=",
  "+",
  "%",
  "%2F",
  "%00",
  ";",
  ":",
  "@",
  "[",
  "]",
  "\\",
  "\t",
  "\n",
  "é",
  "ü",
  "日本語",
  "рус",
  "\u{1f47b}",
  "a",
  "Z",
  "9",
  "-",
  "_",
  ".",
  "~",
  "github.com/owner/name",
  "/abs/path with spaces/repo",
);

const spicyNonEmpty: fc.Arbitrary<string> = fc
  .array(spicyChunk, { minLength: 1, maxLength: 6 })
  .map((parts) => parts.join(""))
  .filter((s) => s.length > 0);

/** Arbitrary parameter names that are none of the ones the unit reads. */
const unrelatedKey: fc.Arbitrary<string> = fc
  .string({ unit: "grapheme" })
  .filter((k) => k !== "path" && k !== "run" && k !== "hash");

const unrelatedEntries: fc.Arbitrary<Array<[string, string]>> = fc.array(
  fc.tuple(unrelatedKey, anyText()),
  { maxLength: 5 },
);

/** Snapshot of everything observable about a `URLSearchParams`. */
function snapshot(params: URLSearchParams): string {
  return JSON.stringify([params.toString(), [...params.entries()]]);
}

function build(entries: Array<[string, string]>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [k, v] of entries) {
    params.append(k, v);
  }
  return params;
}

describe("parseDetailQuery (property)", () => {
  it("returns both strings unchanged when path and the requested key are non-empty", () => {
    fc.assert(
      fc.property(nonEmptyText(), nonEmptyText(), keyArb, (path, value, key) => {
        const params = build([
          ["path", path],
          [key, value],
        ]);
        expect(parseDetailQuery(params, key)).toEqual({ path, value });
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("passes spaces, non-ASCII, and URL-meaningful characters through byte for byte", () => {
    fc.assert(
      fc.property(spicyNonEmpty, spicyNonEmpty, keyArb, (path, value, key) => {
        const params = build([
          [key, value],
          ["path", path],
        ]);
        const result = parseDetailQuery(params, key);
        expect(result).toBeDefined();
        expect(result?.path).toBe(path);
        expect(result?.value).toBe(value);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("survives a serialize/parse round trip of the query string", () => {
    fc.assert(
      fc.property(spicyNonEmpty, spicyNonEmpty, keyArb, (path, value, key) => {
        const original = build([
          ["path", path],
          [key, value],
        ]);
        const reparsed = new URLSearchParams(original.toString());
        expect(parseDetailQuery(reparsed, key)).toEqual({ path, value });
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("returns undefined when path is absent", () => {
    fc.assert(
      fc.property(nonEmptyText(), keyArb, unrelatedEntries, (value, key, extras) => {
        const params = build([...extras, [key, value]]);
        expect(parseDetailQuery(params, key)).toBeUndefined();
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("returns undefined when the requested key is absent", () => {
    fc.assert(
      fc.property(nonEmptyText(), keyArb, unrelatedEntries, (path, key, extras) => {
        const other: DetailKey = key === "run" ? "hash" : "run";
        const params = build([...extras, ["path", path], [other, "supplied"]]);
        expect(parseDetailQuery(params, key)).toBeUndefined();
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("returns undefined when path is present but empty", () => {
    fc.assert(
      fc.property(nonEmptyText(), keyArb, (value, key) => {
        const params = build([
          ["path", ""],
          [key, value],
        ]);
        expect(parseDetailQuery(params, key)).toBeUndefined();
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("returns undefined when the requested key is present but empty", () => {
    fc.assert(
      fc.property(nonEmptyText(), keyArb, (path, key) => {
        const params = build([
          ["path", path],
          [key, ""],
        ]);
        expect(parseDetailQuery(params, key)).toBeUndefined();
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("never substitutes a default or an empty string for a missing parameter", () => {
    fc.assert(
      fc.property(
        fc.option(nonEmptyText(), { nil: undefined }),
        fc.option(nonEmptyText(), { nil: undefined }),
        keyArb,
        (path, value, key) => {
          const entries: Array<[string, string]> = [];
          if (path !== undefined) entries.push(["path", path]);
          if (value !== undefined) entries.push([key, value]);
          const result = parseDetailQuery(build(entries), key);
          if (path === undefined || value === undefined) {
            expect(result).toBeUndefined();
          } else {
            expect(result).toEqual({ path, value });
          }
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("reads the FIRST value of a repeated path", () => {
    fc.assert(
      fc.property(
        fc.tuple(nonEmptyText(), nonEmptyText()).filter(([a, b]) => a !== b),
        nonEmptyText(),
        keyArb,
        ([first, second], value, key) => {
          const params = build([
            ["path", first],
            ["path", second],
            [key, value],
          ]);
          expect(parseDetailQuery(params, key)).toEqual({ path: first, value });
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("reads the FIRST value of a repeated requested key", () => {
    fc.assert(
      fc.property(
        fc.tuple(nonEmptyText(), nonEmptyText()).filter(([a, b]) => a !== b),
        nonEmptyText(),
        keyArb,
        ([first, second], path, key) => {
          const params = build([
            [key, first],
            [key, second],
            ["path", path],
          ]);
          expect(parseDetailQuery(params, key)).toEqual({ path, value: first });
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("rejects a first empty value even when a later duplicate is non-empty", () => {
    fc.assert(
      fc.property(
        nonEmptyText(),
        nonEmptyText(),
        keyArb,
        fc.boolean(),
        (path, value, key, emptyIsPath) => {
          const entries: Array<[string, string]> = emptyIsPath
            ? [
                ["path", ""],
                ["path", path],
                [key, value],
              ]
            : [
                [key, ""],
                [key, value],
                ["path", path],
              ];
          expect(parseDetailQuery(build(entries), key)).toBeUndefined();
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("ignores unrelated parameters such as token, wherever they sit", () => {
    fc.assert(
      fc.property(
        nonEmptyText(),
        nonEmptyText(),
        keyArb,
        unrelatedEntries,
        unrelatedEntries,
        anyText(),
        (path, value, key, before, after, token) => {
          const bare = build([
            ["path", path],
            [key, value],
          ]);
          const cluttered = build([
            ...before,
            ["token", token],
            ["path", path],
            [key, value],
            ...after,
          ]);
          expect(parseDetailQuery(cluttered, key)).toEqual(parseDetailQuery(bare, key));
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("ignores the sibling key it was not asked for", () => {
    fc.assert(
      fc.property(
        nonEmptyText(),
        nonEmptyText(),
        anyText(),
        keyArb,
        (path, value, otherValue, key) => {
          const other: DetailKey = key === "run" ? "hash" : "run";
          const params = build([
            ["path", path],
            [key, value],
            [other, otherValue],
          ]);
          expect(parseDetailQuery(params, key)).toEqual({ path, value });
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("does not validate the shape of the value it returns", () => {
    const malformed = fc.constantFrom(
      "not-a-hash",
      "ZZZZ",
      "0",
      " ",
      "\t",
      "../../etc/passwd",
      "sha256:deadbeef",
      "0".repeat(200),
      "run id with spaces",
      "\u{1f47b}",
      "%2e%2e%2f",
      "null",
      "undefined",
      "-1",
    );
    fc.assert(
      fc.property(spicyNonEmpty, malformed, keyArb, (path, value, key) => {
        const params = build([
          ["path", path],
          [key, value],
        ]);
        expect(parseDetailQuery(params, key)).toEqual({ path, value });
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("is total: any params and either key yield a result or undefined, never a throw", () => {
    const anyEntries = fc.array(fc.tuple(anyText(), anyText()), {
      maxLength: 8,
    });
    fc.assert(
      fc.property(anyEntries, keyArb, (entries, key) => {
        const params = build(entries);
        const result = parseDetailQuery(params, key);
        if (result !== undefined) {
          expect(typeof result.path).toBe("string");
          expect(typeof result.value).toBe("string");
          expect(result.path.length).toBeGreaterThan(0);
          expect(result.value.length).toBeGreaterThan(0);
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("is pure: it does not mutate the params it is given", () => {
    const anyEntries = fc.array(fc.tuple(anyText(), anyText()), {
      maxLength: 8,
    });
    fc.assert(
      fc.property(
        anyEntries,
        nonEmptyText(),
        nonEmptyText(),
        keyArb,
        (entries, path, value, key) => {
          const params = build([...entries, ["path", path], [key, value]]);
          const before = snapshot(params);
          parseDetailQuery(params, key);
          expect(snapshot(params)).toBe(before);
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it("is deterministic: repeated calls on equal params agree", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(anyText(), anyText()), { maxLength: 8 }),
        keyArb,
        (entries, key) => {
          const first = parseDetailQuery(build(entries), key);
          const second = parseDetailQuery(build(entries), key);
          expect(second).toEqual(first);
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

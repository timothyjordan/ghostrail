import fc from "fast-check";
/**
 * Property tests for `renderRegistry` (src/global/registry.ts).
 *
 * Oracle: the TJ-1544 spec only.
 *
 * The headline property has a stated precondition: the round trip
 * `parseRegistry(renderRegistry(entries)) === entries` holds **for any entries
 * with unique paths**. The generators below enforce that with
 * `fc.uniqueArray(..., { selector })`, because feeding render an array that
 * breaks its own precondition would be a broken test rather than a found bug.
 * The spec also states the asymmetry directly (duplicate paths render fine and
 * then fail to parse), so that gets its own property with its own generator.
 */
import { describe, expect, it } from "vitest";
import { type Ghostrail, parseRegistry, renderRegistry } from "../../src/global/registry.js";

const RUNS = 300;

/** Strings that are legal JS but awkward in TOML. */
const nastyBits = [
  "",
  " ",
  "\t",
  "\n",
  "\r",
  "\r\n",
  '"',
  "'",
  '"""',
  "'''",
  "\\",
  "\\n",
  "\\u0041",
  "#",
  "=",
  "# comment",
  "watch = false",
  "[[ghostrail]]",
  "[ghostrail]",
  "café",
  "日本語",
  "🚂",
  "👩‍👩‍👧‍👦",
  "plain",
];

const nastyString: fc.Arbitrary<string> = fc.oneof(
  fc.string(),
  fc.constantFrom(...nastyBits),
  fc
    .array(fc.constantFrom(...nastyBits), { minLength: 1, maxLength: 4 })
    .map((parts) => parts.join("")),
  fc.tuple(fc.string(), fc.constantFrom(...nastyBits), fc.string()).map(([a, b, c]) => a + b + c),
);

/** Restricted to characters with no TOML meaning, for formatting-level checks. */
const tameString: fc.Arbitrary<string> = fc
  .array(fc.constantFrom("a", "b", "z", "0", "9", "-", "_", ".", "/"), { maxLength: 16 })
  .map((cs) => cs.join(""));

const ghostrailArb = (str: fc.Arbitrary<string> = nastyString): fc.Arbitrary<Ghostrail> =>
  fc.record({ name: str, path: str, added: str, watch: fc.boolean() });

/** Arrays honouring the round-trip precondition: paths are unique. */
const uniquePathEntries = (str: fc.Arbitrary<string> = nastyString) =>
  fc.uniqueArray(ghostrailArb(str), {
    selector: (e) => e.path,
    maxLength: 8,
  });

/** Arrays that deliberately break it: at least one path appears twice. */
const duplicatePathEntries = fc
  .tuple(uniquePathEntries(tameString), fc.nat(), fc.nat(), tameString)
  .filter(([entries]) => entries.length > 0)
  .map(([entries, pick, at, name]) => {
    const source = entries[pick % entries.length] as Ghostrail;
    const clone: Ghostrail = { ...source, name };
    const out = [...entries];
    out.splice(at % (out.length + 1), 0, clone);
    return out;
  });

const blockCount = (toml: string): number =>
  toml.split(/\r?\n/).filter((line) => line.trim() === "[[ghostrail]]").length;

describe("renderRegistry properties", () => {
  it("round-trips through parseRegistry for any entries with unique paths", () => {
    fc.assert(
      fc.property(uniquePathEntries(), (entries) => {
        expect(parseRegistry(renderRegistry(entries))).toEqual(entries);
      }),
      { numRuns: RUNS },
    );
  });

  it("round-trips tame entries too (a narrower, faster-shrinking restatement)", () => {
    fc.assert(
      fc.property(uniquePathEntries(tameString), (entries) => {
        expect(parseRegistry(renderRegistry(entries))).toEqual(entries);
      }),
      { numRuns: RUNS },
    );
  });

  it("preserves order exactly: nothing sorts", () => {
    fc.assert(
      fc.property(uniquePathEntries(), (entries) => {
        const parsed = parseRegistry(renderRegistry(entries));
        expect(parsed?.map((e) => e.path)).toEqual(entries.map((e) => e.path));
        expect(parsed?.map((e) => e.name)).toEqual(entries.map((e) => e.name));
      }),
      { numRuns: RUNS },
    );
  });

  it("is stable under a second render: rendering a round-tripped array reproduces the file", () => {
    fc.assert(
      fc.property(uniquePathEntries(), (entries) => {
        const once = renderRegistry(entries);
        const parsed = parseRegistry(once);
        expect(parsed).toBeDefined();
        expect(renderRegistry(parsed as Ghostrail[])).toBe(once);
      }),
      { numRuns: RUNS },
    );
  });

  it("emits one block per entry, for any array at all", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(tameString), { maxLength: 8 }), (entries) => {
        expect(blockCount(renderRegistry(entries))).toBe(entries.length);
      }),
      { numRuns: RUNS },
    );
  });

  it("always ends with a trailing newline", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(), { maxLength: 8 }), (entries) => {
        expect(renderRegistry(entries).endsWith("\n")).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it("always starts with a comment header", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(), { maxLength: 8 }), (entries) => {
        expect(renderRegistry(entries).startsWith("#")).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it("writes watch as a bare TOML boolean, never a quoted string", () => {
    fc.assert(
      fc.property(uniquePathEntries(tameString), (entries) => {
        const toml = renderRegistry(entries);
        const bare = toml.split(/\r?\n/).filter((line) => /^\s*watch\s*=/.test(line));
        expect(bare).toHaveLength(entries.length);
        for (const line of bare) expect(line).toMatch(/^\s*watch\s*=\s*(true|false)\s*$/);
      }),
      { numRuns: RUNS },
    );
  });

  it("is deterministic: equal inputs give an identical string", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(), { maxLength: 8 }), (entries) => {
        const copy = entries.map((e) => ({ ...e }));
        expect(renderRegistry(copy)).toBe(renderRegistry(entries));
        expect(renderRegistry(entries)).toBe(renderRegistry(entries));
      }),
      { numRuns: RUNS },
    );
  });

  it("never throws, for any array including ones that break the precondition", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(), { maxLength: 12 }), (entries) => {
        expect(() => renderRegistry(entries)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it("does not mutate the array or the entries it is given", () => {
    fc.assert(
      fc.property(fc.array(ghostrailArb(), { maxLength: 8 }), (entries) => {
        const before = structuredClone(entries);
        renderRegistry(entries);
        expect(entries).toEqual(before);
      }),
      { numRuns: RUNS },
    );
  });

  it("is asymmetric on purpose: duplicate paths render, then fail to parse", () => {
    // Stated by the spec, so it is asserted rather than avoided.
    fc.assert(
      fc.property(duplicatePathEntries, (entries) => {
        const toml = renderRegistry(entries);
        expect(blockCount(toml)).toBe(entries.length);
        expect(parseRegistry(toml)).toBeUndefined();
      }),
      { numRuns: RUNS },
    );
  });
});

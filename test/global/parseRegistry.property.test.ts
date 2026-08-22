import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Ghostrail, parseRegistry, renderRegistry } from "../../src/global/registry.js";

/**
 * Property tests for `parseRegistry`, written from the TJ-1544 spec only.
 *
 * The spec states the round-trip property with an explicit precondition:
 * `parseRegistry(renderRegistry(entries))` equals `entries` *for any entries
 * with unique paths*. Entries sharing a path are rendered as two blocks and
 * then rejected by the parse, on purpose. So every round-trip generator below
 * uses `fc.uniqueArray` keyed on `path`; violating the precondition would make
 * the property wrong rather than the code.
 */

const FIELD_NAMES = ["name", "path", "added", "watch"] as const;
type Field = (typeof FIELD_NAMES)[number];

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/**
 * Characters that need no TOML escaping, so the hand-built documents below can
 * quote a value without implementing an escaper of their own.
 */
const SAFE_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./ ".split("");

const safeString = fc
  .array(fc.constantFrom(...SAFE_CHARS), { maxLength: 16 })
  .map((cs) => cs.join(""));

const safePath = fc
  .array(fc.constantFrom(...SAFE_CHARS), { minLength: 1, maxLength: 16 })
  .map((cs) => `/${cs.join("")}`);

/** Strings that stress whatever escaping `renderRegistry` has to do. */
const trickyString = fc.oneof(
  fc.string(),
  fc.string({ unit: "grapheme" }),
  fc.constantFrom(
    "",
    " ",
    "  padded  ",
    '"',
    '"""',
    "\\",
    "\\n",
    "'",
    "'''",
    "\n",
    "\r\n",
    "\t",
    "#",
    "# not a comment",
    "=",
    "[[ghostrail]]",
    'name = "injected"',
    "\u0000",
    "caf\u00e9",
    "\u{1F680}",
    "line one\nline two",
    "C:\\Users\\repo",
  ),
);

const safeEntry: fc.Arbitrary<Ghostrail> = fc.record({
  name: safeString,
  path: safePath,
  added: safeString,
  watch: fc.boolean(),
});

const trickyEntry: fc.Arbitrary<Ghostrail> = fc.record({
  name: trickyString,
  path: trickyString,
  added: trickyString,
  watch: fc.boolean(),
});

/** The spec's precondition, expressed once: entries with unique paths. */
function uniqueByPath(arb: fc.Arbitrary<Ghostrail>, maxLength = 8): fc.Arbitrary<Ghostrail[]> {
  return fc.uniqueArray(arb, { selector: (e) => e.path, maxLength });
}

// ---------------------------------------------------------------------------
// Hand-built TOML, so a property can describe files `renderRegistry` never
// writes (unknown keys, a corrupted field, a duplicated path).
// ---------------------------------------------------------------------------

type Literals = Record<string, string>;

/** Safe only for values drawn from SAFE_CHARS, which is all this file quotes. */
const quoted = (s: string) => `"${s}"`;

const literalsOf = (e: Ghostrail): Literals => ({
  name: quoted(e.name),
  path: quoted(e.path),
  added: quoted(e.added),
  watch: String(e.watch),
});

const blockOf = (lits: Literals): string =>
  ["[[ghostrail]]", ...Object.entries(lits).map(([k, v]) => `${k} = ${v}`)].join("\n");

const documentOf = (blocks: string[]): string => `${blocks.join("\n\n")}\n`;

const handWritten = (entries: readonly Ghostrail[]): string =>
  documentOf(entries.map((e) => blockOf(literalsOf(e))));

/** Wrapping index into a non-empty array, typed so `noUncheckedIndexedAccess` is happy. */
const at = <T>(xs: readonly T[], i: number): T => xs[i % xs.length] as T;

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe("parseRegistry: round-trips renderRegistry for entries with unique paths", () => {
  it("recovers exactly the entries that were rendered", () => {
    fc.assert(
      fc.property(uniqueByPath(safeEntry), (entries) => {
        expect(parseRegistry(renderRegistry(entries))).toEqual(entries);
      }),
      { numRuns: 200 },
    );
  });

  it("recovers entries whose fields contain quotes, backslashes, newlines, and unicode", () => {
    // The spec puts no character restriction on the round trip: it holds "for
    // any entries with unique paths".
    fc.assert(
      fc.property(uniqueByPath(trickyEntry), (entries) => {
        expect(parseRegistry(renderRegistry(entries))).toEqual(entries);
      }),
      { numRuns: 300 },
    );
  });

  it("preserves the given order rather than sorting, however the entries are ordered", () => {
    fc.assert(
      fc.property(uniqueByPath(safeEntry), (entries) => {
        // Worst case for an implementation that sorts: strictly descending paths.
        const descending = [...entries].sort((a, b) => (a.path < b.path ? 1 : -1));
        const out = parseRegistry(renderRegistry(descending));
        expect(out?.map((e) => e.path)).toEqual(descending.map((e) => e.path));
      }),
      { numRuns: 200 },
    );
  });

  it("round-trips a hand-written file, not just one renderRegistry produced", () => {
    fc.assert(
      fc.property(uniqueByPath(safeEntry), (entries) => {
        expect(parseRegistry(handWritten(entries))).toEqual(entries);
      }),
      { numRuns: 200 },
    );
  });
});

describe("parseRegistry: any duplicated path anywhere makes the file malformed", () => {
  it("returns undefined however the duplicate is positioned", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 6).filter((es) => es.length >= 1),
        fc.nat(),
        fc.nat(),
        safeString,
        fc.boolean(),
        (entries, pick, insertAt, name, watch) => {
          const source = at(entries, pick);
          const duplicate: Ghostrail = { ...source, name, watch };
          const blocks = entries.map((e) => blockOf(literalsOf(e)));
          blocks.splice(insertAt % (blocks.length + 1), 0, blockOf(literalsOf(duplicate)));
          expect(parseRegistry(documentOf(blocks))).toBeUndefined();
        },
      ),
      { numRuns: 200 },
    );
  });

  it("returns undefined for the file renderRegistry writes from entries sharing a path", () => {
    // The spec calls this asymmetry out: render is dumb and writes two blocks,
    // parse rejects them.
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 6).filter((es) => es.length >= 1),
        fc.nat(),
        safeString,
        (entries, pick, name) => {
          const source = at(entries, pick);
          expect(parseRegistry(renderRegistry([...entries, { ...source, name }]))).toBeUndefined();
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("parseRegistry: one bad entry rejects the whole file, wherever it sits", () => {
  const WRONG_LITERALS: Record<Field, string[]> = {
    name: ["42", "true", '["x"]', "{ a = 1 }", "2026-08-21"],
    path: ["0", "false", '["/x"]', "{ a = 1 }", "1.5"],
    added: ["2026-08-21", "20260821", "true", '["2026-08-21"]'],
    watch: ['"true"', '"false"', "1", "0", "[true]", "{ a = 1 }"],
  };

  const badField = fc
    .constantFrom(...FIELD_NAMES)
    .chain((field) =>
      fc.constantFrom(...WRONG_LITERALS[field]).map((literal) => ({ field, literal })),
    );

  it("returns undefined when any single entry is missing any single field", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 6).filter((es) => es.length >= 1),
        fc.nat(),
        fc.constantFrom(...FIELD_NAMES),
        (entries, at, field) => {
          const index = at % entries.length;
          const blocks = entries.map((e, i) => {
            const lits = literalsOf(e);
            if (i !== index) return blockOf(lits);
            return blockOf(Object.fromEntries(Object.entries(lits).filter(([k]) => k !== field)));
          });
          const out = parseRegistry(documentOf(blocks));
          expect(out).toBeUndefined();
          // Never a filtered subset of the entries that were fine.
          expect(Array.isArray(out)).toBe(false);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("returns undefined when any single entry has any single wrong-typed field", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 6).filter((es) => es.length >= 1),
        fc.nat(),
        badField,
        (entries, at, bad) => {
          const index = at % entries.length;
          const blocks = entries.map((e, i) => {
            const lits = literalsOf(e);
            return blockOf(i === index ? { ...lits, [bad.field]: bad.literal } : lits);
          });
          const out = parseRegistry(documentOf(blocks));
          expect(out).toBeUndefined();
          expect(Array.isArray(out)).toBe(false);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("parseRegistry: unknown keys are ignored and never survive", () => {
  const unknownKey = fc
    .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz_".split("")), {
      minLength: 1,
      maxLength: 8,
    })
    .map((cs) => cs.join(""))
    .filter((k) => !(FIELD_NAMES as readonly string[]).includes(k));

  const unknownValue = fc.constantFrom(
    '"a string"',
    "42",
    "1.5",
    "true",
    "false",
    "2026-08-21",
    '["a", "b"]',
    "{ nested = true }",
  );

  const extras = fc
    .uniqueArray(fc.tuple(unknownKey, unknownValue), { selector: ([k]) => k, maxLength: 4 })
    .map((pairs) => Object.fromEntries(pairs) as Literals);

  it("parses the entry anyway and returns only the four known fields", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 6),
        fc.array(extras, { maxLength: 6 }),
        (entries, adds) => {
          const blocks = entries.map((e, i) => blockOf({ ...literalsOf(e), ...(adds[i] ?? {}) }));
          const out = parseRegistry(documentOf(blocks));
          expect(out).toEqual(entries);
          for (const entry of out ?? []) {
            expect(Object.keys(entry).sort()).toEqual(["added", "name", "path", "watch"]);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("parseRegistry: an empty registry is a real state", () => {
  const commentOrBlank = fc.oneof(
    safeString.map((s) => `#${s}`),
    fc.constant(""),
    fc.constant("   "),
    fc.constant("\t"),
  );

  it("returns [] for any file of only comments and blank lines", () => {
    fc.assert(
      fc.property(fc.array(commentOrBlank, { maxLength: 12 }), (lines) => {
        expect(parseRegistry(lines.join("\n"))).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it("returns [] for an explicitly empty array, wherever the comments fall", () => {
    fc.assert(
      fc.property(
        fc.array(commentOrBlank, { maxLength: 6 }),
        fc.array(commentOrBlank, { maxLength: 6 }),
        (before, after) => {
          const toml = [...before, "ghostrail = []", ...after].join("\n");
          expect(parseRegistry(toml)).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("parseRegistry: total, and its result always satisfies the registry invariants", () => {
  const fragment = fc.oneof(
    fc.constantFrom(
      "[[ghostrail]]",
      "[ghostrail]",
      "ghostrail = []",
      "ghostrail = 3",
      'ghostrail = "x"',
      "ghostrail = [1, 2]",
      'name = "repo"',
      "name =",
      "name = 42",
      'path = "/repos/repo"',
      "path = 3",
      'added = "2026-08-21"',
      "added = 2026-08-21",
      "watch = true",
      "watch = false",
      'watch = "true"',
      "# a comment",
      "",
      "[[",
      "]]",
      '"""',
      "= 1",
      "a.b.c = 1",
    ),
    fc.string(),
    fc.string({ unit: "binary" }),
  );

  const anyDocument = fc.oneof(
    fc.string(),
    fc.string({ unit: "binary" }),
    fc.array(fragment, { maxLength: 14 }).map((ls) => ls.join("\n")),
  );

  it("never throws for any string input", () => {
    fc.assert(
      fc.property(anyDocument, (toml) => {
        expect(() => parseRegistry(toml)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });

  it("returns either undefined or well-formed entries with unique paths", () => {
    fc.assert(
      fc.property(anyDocument, (toml) => {
        const out = parseRegistry(toml);
        if (out === undefined) return;
        expect(Array.isArray(out)).toBe(true);
        for (const entry of out) {
          expect(Object.keys(entry).sort()).toEqual(["added", "name", "path", "watch"]);
          expect(typeof entry.name).toBe("string");
          expect(typeof entry.path).toBe("string");
          expect(typeof entry.added).toBe("string");
          expect(typeof entry.watch).toBe("boolean");
        }
        // "A parsed registry never contains duplicate paths."
        expect(new Set(out.map((e) => e.path)).size).toBe(out.length);
      }),
      { numRuns: 500 },
    );
  });

  it("re-renders anything it accepted, and parses it back unchanged", () => {
    // Follows from the round-trip property plus the uniqueness invariant: every
    // array parseRegistry can return already satisfies the precondition.
    fc.assert(
      fc.property(anyDocument, (toml) => {
        const out = parseRegistry(toml);
        if (out === undefined) return;
        expect(parseRegistry(renderRegistry(out))).toEqual(out);
      }),
      { numRuns: 500 },
    );
  });

  // The spec now pins this: the array and its entries are fresh on every call,
  // so nothing is cached or shared between parses.
  it("returns an array the caller may mutate without affecting later parses", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 4).filter((es) => es.length >= 1),
        (entries) => {
          const text = handWritten(entries);
          const first = parseRegistry(text);
          expect(first).toBeDefined();
          (first as Ghostrail[]).length = 0;
          expect(parseRegistry(text)).toEqual(entries);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("does not share entry objects between parses", () => {
    fc.assert(
      fc.property(
        uniqueByPath(safeEntry, 4).filter((es) => es.length >= 1),
        (entries) => {
          const text = handWritten(entries);
          const a = parseRegistry(text) as Ghostrail[];
          const b = parseRegistry(text) as Ghostrail[];
          expect(a[0]).not.toBe(b[0]);
          expect(a[0]).toEqual(b[0]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

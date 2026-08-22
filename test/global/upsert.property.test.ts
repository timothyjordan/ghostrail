import fc from "fast-check";
/**
 * Property tests for `upsert` (src/global/registry.ts).
 *
 * Oracle: the TJ-1544 spec only. upsert "returns a new array with `entry` added
 * or replacing the existing entry at the same `path`"; replacing keeps
 * position, adding appends, path comparison is exact string equality, neither
 * argument is mutated, and it never throws.
 *
 * Precondition on the inputs: the spec establishes that "a parsed registry
 * never contains duplicate paths" (parseRegistry rejects a file that does), and
 * says outright that upsert's behaviour on a hand-built duplicate is "not a
 * promise worth relying on". So every generator here produces registries with
 * unique paths, except the one that only checks upsert never throws.
 */
import { describe, expect, it } from "vitest";
import {
  type Ghostrail,
  parseRegistry,
  renderRegistry,
  upsert,
} from "../../src/global/registry.js";

const RUNS = 300;

/**
 * A small pool of near-miss paths, so a generated entry lands on an existing
 * path often, and so "exact string equality" is under constant pressure from
 * trailing slashes, case, and "./" prefixes.
 */
const pathPool = [
  "/repos/a",
  "/repos/a/",
  "/repos/A",
  "./repos/a",
  "repos/a",
  "/repos/a ",
  "/repos/b",
  "/repos/c",
  "/repos/caf\u00e9",
  "/repos/cafe\u0301",
  "",
  "/repos/🚂",
];

const pathArb = fc.oneof(fc.constantFrom(...pathPool), fc.string());

const ghostrailArb: fc.Arbitrary<Ghostrail> = fc.record({
  name: fc.oneof(fc.string(), fc.constantFrom("", "alpha", "bravo", "🚂", 'a "b"')),
  path: pathArb,
  added: fc.oneof(fc.constantFrom("2026-08-21", "1999-01-01", ""), fc.string()),
  watch: fc.boolean(),
});

/** Registries as they can actually exist: unique paths. */
const registryArb = fc.uniqueArray(ghostrailArb, {
  selector: (e) => e.path,
  maxLength: 6,
});

const indexOfPath = (entries: readonly Ghostrail[], path: string): number =>
  entries.findIndex((e) => e.path === path);

describe("upsert properties", () => {
  it("replaces in place, or appends, and nothing else", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const i = indexOfPath(entries, entry.path);
        const expected =
          i === -1 ? [...entries, entry] : entries.map((e, j) => (j === i ? entry : e));
        expect(upsert(entries, entry)).toEqual(expected);
      }),
      { numRuns: RUNS },
    );
  });

  it("keeps the position of a replaced entry", () => {
    fc.assert(
      fc.property(registryArb, fc.nat(), ghostrailArb, (entries, pick, patch) => {
        fc.pre(entries.length > 0);
        const i = pick % entries.length;
        const entry: Ghostrail = { ...patch, path: (entries[i] as Ghostrail).path };
        const out = upsert(entries, entry);
        expect(out).toHaveLength(entries.length);
        expect(out[i]).toEqual(entry);
        expect(out.map((e) => e.path)).toEqual(entries.map((e) => e.path));
      }),
      { numRuns: RUNS },
    );
  });

  it("leaves every other entry exactly as it was when replacing", () => {
    fc.assert(
      fc.property(registryArb, fc.nat(), ghostrailArb, (entries, pick, patch) => {
        fc.pre(entries.length > 0);
        const i = pick % entries.length;
        const out = upsert(entries, { ...patch, path: (entries[i] as Ghostrail).path });
        for (let j = 0; j < entries.length; j += 1) {
          if (j !== i) expect(out[j]).toEqual(entries[j]);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("appends a new path last, keeping the existing order intact", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        fc.pre(indexOfPath(entries, entry.path) === -1);
        const out = upsert(entries, entry);
        expect(out).toHaveLength(entries.length + 1);
        expect(out[out.length - 1]).toEqual(entry);
        expect(out.slice(0, entries.length)).toEqual([...entries]);
      }),
      { numRuns: RUNS },
    );
  });

  it("changes length by exactly 0 (replace) or 1 (add)", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const grew = indexOfPath(entries, entry.path) === -1 ? 1 : 0;
        expect(upsert(entries, entry)).toHaveLength(entries.length + grew);
      }),
      { numRuns: RUNS },
    );
  });

  it("always ends up with the entry present, exactly once, at its path", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const out = upsert(entries, entry);
        const hits = out.filter((e) => e.path === entry.path);
        expect(hits).toHaveLength(1);
        expect(hits[0]).toEqual(entry);
      }),
      { numRuns: RUNS },
    );
  });

  it("preserves the unique-path invariant of the registry", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const paths = upsert(entries, entry).map((e) => e.path);
        expect(new Set(paths).size).toBe(paths.length);
      }),
      { numRuns: RUNS },
    );
  });

  it("is idempotent: upserting the same entry twice changes nothing the second time", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const once = upsert(entries, entry);
        expect(upsert(once, entry)).toEqual(once);
      }),
      { numRuns: RUNS },
    );
  });

  it("mutates neither argument, and returns a fresh array", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const entriesBefore = structuredClone(entries);
        const entryBefore = structuredClone(entry);
        const out = upsert(entries, entry);
        expect(entries).toEqual(entriesBefore);
        expect(entry).toEqual(entryBefore);
        expect(out).not.toBe(entries);
      }),
      { numRuns: RUNS },
    );
  });

  it("never throws, for any array at all", () => {
    // Unconditional in the spec, so this one drops the unique-path precondition.
    fc.assert(
      fc.property(fc.array(ghostrailArb, { maxLength: 8 }), ghostrailArb, (entries, entry) => {
        expect(() => upsert(entries, entry)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it("produces a registry that still round-trips through render and parse", () => {
    // Legal because upsert preserves unique paths, which is the round trip's
    // stated precondition.
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, entry) => {
        const out = upsert(entries, entry);
        expect(parseRegistry(renderRegistry(out))).toEqual(out);
      }),
      { numRuns: RUNS },
    );
  });

  it("agrees with a fold: upserting a sequence keeps first-seen positions", () => {
    fc.assert(
      fc.property(registryArb, fc.array(ghostrailArb, { maxLength: 5 }), (start, adds) => {
        const out = adds.reduce<Ghostrail[]>((acc, e) => upsert(acc, e), [...start]);
        // Every path ever seen is present exactly once, in first-seen order.
        const firstSeen: string[] = [];
        for (const e of [...start, ...adds]) {
          if (!firstSeen.includes(e.path)) firstSeen.push(e.path);
        }
        expect(out.map((e) => e.path)).toEqual(firstSeen);
        // And each holds the last value written for that path.
        for (const path of firstSeen) {
          const last = [...start, ...adds].filter((e) => e.path === path).pop();
          expect(out.find((e) => e.path === path)).toEqual(last);
        }
      }),
      { numRuns: RUNS },
    );
  });

  // Whether the result holds the caller's `entry` object itself or a copy of it
  // is not stated anywhere in the spec, and either satisfies "neither argument
  // is mutated". Left undetermined rather than guessed at.
  // The spec now pins this: no defensive copy. The guarantee worth relying on
  // is that neither argument is mutated, not that the entry gets cloned.
  it("stores the caller's entry object by reference", () => {
    fc.assert(
      fc.property(registryArb, ghostrailArb, (entries, incoming) => {
        const out = upsert(entries, incoming);
        expect(out.find((e) => e.path === incoming.path)).toBe(incoming);
      }),
      { numRuns: RUNS },
    );
  });
});

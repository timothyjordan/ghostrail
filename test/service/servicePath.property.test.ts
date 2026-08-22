import * as posix from "node:path/posix";
import * as fc from "fast-check";
/**
 * Property tests for `servicePath`, derived only from the spec
 * (`# Spec: a generated service unit carries a usable PATH`) and the public
 * declaration `servicePath(inherited: string | undefined, exec: string): string`.
 *
 * Spec claims under test:
 *  - entries are colon-separated and order is preserved;
 *  - the directory of `exec` comes first when `exec` is absolute and that
 *    directory is not already in the list;
 *  - relative and empty entries are dropped;
 *  - entries containing a quote, a backslash, a newline, or a carriage return
 *    are dropped;
 *  - duplicates are dropped, keeping the first occurrence;
 *  - the result is never empty: the fallback is `/usr/local/bin:/usr/bin:/bin`;
 *  - an `undefined` inherited PATH is the no-entries case, not an error.
 */
import { describe, expect, it } from "vitest";
import { servicePath } from "../../src/service/unit.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

const FALLBACK = "/usr/local/bin:/usr/bin:/bin";

/** Characters the spec says end the quoting early or escape the next thing. */
const HOSTILE = /["\\\n\r]/;

const ALNUM = "abcdefgXYZ0123456789".split("");
const SAFE_TAIL = "abcdefgXYZ0123456789 -_%+@".split("");

/** A path segment that is non-empty, hostile-free, colon-free, and not `.`/`..`. */
const segment = fc
  .tuple(
    fc.constantFrom(...ALNUM),
    fc.string({ unit: fc.constantFrom(...SAFE_TAIL), maxLength: 5 }),
  )
  .map(([head, tail]) => head + tail);

/** An absolute, clean directory: `/a`, `/a/b`, `/a/b/c`. */
const absDir = fc
  .array(segment, { minLength: 1, maxLength: 3 })
  .map((parts) => `/${parts.join("/")}`);

/** An absolute, clean file path, so its dirname is absolute and clean. */
const absExec = fc.tuple(absDir, segment).map(([dir, base]) => `${dir}/${base}`);

/** A relative entry: never absolute, so the spec says it is dropped. */
const relEntry = fc.oneof(
  segment,
  fc.tuple(segment, segment).map(([a, b]) => `${a}/${b}`),
  segment.map((s) => `./${s}`),
  segment.map((s) => `../${s}`),
);

/** An otherwise-absolute entry poisoned with one hostile character. */
const hostileEntry = fc
  .tuple(absDir, fc.constantFrom('"', "\\", "\n", "\r"), segment)
  .map(([dir, bad, tail]) => `${dir}/${bad}${tail}`);

/** Entries that must never survive: empty, relative, or hostile. */
const droppedEntry = fc.oneof(fc.constant(""), relEntry, hostileEntry);

const anyEntry = fc.oneof(absDir, droppedEntry);

const inheritedFrom = (entry: fc.Arbitrary<string>, maxLength = 8) =>
  fc.array(entry, { maxLength }).map((entries) => entries.join(":"));

const inherited = inheritedFrom(anyEntry);

/** `inherited`, plus `undefined`, which the spec calls the no-entries case. */
const maybeInherited = fc.oneof(inherited, fc.constant(undefined));

/** Absolute or relative exec, both clean of hostile characters. */
const anyExec = fc.oneof(absExec, relEntry);

const split = (value: string) => value.split(":");

/** The whole spec, as a single reference implementation of the contract. */
function expected(inheritedValue: string | undefined, exec: string): string {
  const raw = inheritedValue === undefined ? [] : inheritedValue.split(":");
  const kept: string[] = [];
  for (const entry of raw) {
    if (entry === "") continue; // empty entries are dropped
    if (!entry.startsWith("/")) continue; // relative entries are dropped
    if (HOSTILE.test(entry)) continue; // quote/backslash/newline/CR are dropped
    if (!kept.includes(entry)) kept.push(entry); // duplicates dropped, first kept
  }
  if (exec.startsWith("/")) {
    const dir = posix.dirname(exec);
    if (!kept.includes(dir)) kept.unshift(dir); // exec's directory comes first
  }
  return kept.length > 0 ? kept.join(":") : FALLBACK;
}

describe("servicePath (property)", () => {
  it("matches the spec exactly for every combination of entry kinds", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        expect(servicePath(inheritedValue, exec)).toBe(expected(inheritedValue, exec));
      }),
      RUNS,
    );
  });

  it("never returns an empty string", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        expect(servicePath(inheritedValue, exec)).not.toBe("");
      }),
      RUNS,
    );
  });

  it("never emits an empty entry", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        for (const entry of split(servicePath(inheritedValue, exec))) {
          expect(entry).not.toBe("");
        }
      }),
      RUNS,
    );
  });

  it("never emits a relative entry", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        for (const entry of split(servicePath(inheritedValue, exec))) {
          expect(entry.startsWith("/")).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("never emits an entry containing a quote, backslash, newline, or carriage return", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        for (const entry of split(servicePath(inheritedValue, exec))) {
          expect(HOSTILE.test(entry)).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("never emits a duplicate entry", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        const entries = split(servicePath(inheritedValue, exec));
        expect(new Set(entries).size).toBe(entries.length);
      }),
      RUNS,
    );
  });

  it("invents nothing: every entry is an inherited entry or the exec directory, unless it is the fallback", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        const result = servicePath(inheritedValue, exec);
        if (result === FALLBACK) return;
        const allowed = new Set(inheritedValue === undefined ? [] : inheritedValue.split(":"));
        if (exec.startsWith("/")) allowed.add(posix.dirname(exec));
        for (const entry of split(result)) {
          expect(allowed.has(entry)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("preserves the relative order of the surviving inherited entries", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { maxLength: 8 }), anyExec, (entries, exec) => {
        const result = split(servicePath(entries.join(":"), exec));
        const inputOrder = entries.filter((entry) => result.includes(entry));
        const resultOrder = result.filter((entry) => entries.includes(entry));
        // Compare as first-occurrence sequences: duplicates collapse to the first.
        const dedupe = (list: string[]) => list.filter((v, i) => list.indexOf(v) === i);
        expect(resultOrder).toEqual(dedupe(inputOrder));
      }),
      RUNS,
    );
  });

  it("puts the exec directory first when exec is absolute and that directory is not already listed", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { maxLength: 8 }), absExec, (entries, exec) => {
        const dir = posix.dirname(exec);
        fc.pre(!entries.includes(dir));
        const result = split(servicePath(entries.join(":"), exec));
        expect(result[0]).toBe(dir);
      }),
      RUNS,
    );
  });

  it("always includes the exec directory exactly once when exec is absolute", () => {
    fc.assert(
      fc.property(maybeInherited, absExec, (inheritedValue, exec) => {
        const dir = posix.dirname(exec);
        const entries = split(servicePath(inheritedValue, exec));
        expect(entries.filter((entry) => entry === dir)).toEqual([dir]);
      }),
      RUNS,
    );
  });

  it("keeps an already-listed exec directory where it was, rather than moving it", () => {
    fc.assert(
      fc.property(fc.array(absDir, { minLength: 1, maxLength: 5 }), absExec, (dirs, exec) => {
        const dir = posix.dirname(exec);
        fc.pre(!dirs.includes(dir));
        const entries = [...dirs, dir];
        const result = split(servicePath(entries.join(":"), exec));
        const deduped = entries.filter((v, i) => entries.indexOf(v) === i);
        expect(result).toEqual(deduped);
      }),
      RUNS,
    );
  });

  it("adds nothing to the list when exec is relative", () => {
    fc.assert(
      fc.property(fc.array(absDir, { minLength: 1, maxLength: 5 }), relEntry, (dirs, exec) => {
        const deduped = dirs.filter((v, i) => dirs.indexOf(v) === i);
        expect(servicePath(dirs.join(":"), exec)).toBe(deduped.join(":"));
      }),
      RUNS,
    );
  });

  it("falls back to /usr/local/bin:/usr/bin:/bin when nothing survives", () => {
    fc.assert(
      fc.property(inheritedFrom(droppedEntry), relEntry, (inheritedValue, exec) => {
        expect(servicePath(inheritedValue, exec)).toBe(FALLBACK);
      }),
      RUNS,
    );
  });

  it("treats an undefined inherited PATH as the no-entries case, not an error", () => {
    fc.assert(
      fc.property(anyExec, (exec) => {
        expect(servicePath(undefined, exec)).toBe(servicePath("", exec));
      }),
      RUNS,
    );
  });

  it("is idempotent: feeding the result back in changes nothing", () => {
    fc.assert(
      fc.property(maybeInherited, anyExec, (inheritedValue, exec) => {
        const once = servicePath(inheritedValue, exec);
        expect(servicePath(once, exec)).toBe(once);
      }),
      RUNS,
    );
  });

  it("is unchanged by duplicating every inherited entry", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { maxLength: 6 }), anyExec, (entries, exec) => {
        const doubled = entries.flatMap((entry) => [entry, entry]);
        expect(servicePath(doubled.join(":"), exec)).toBe(servicePath(entries.join(":"), exec));
      }),
      RUNS,
    );
  });

  it("is unchanged by prepending the exec directory to the inherited PATH", () => {
    fc.assert(
      fc.property(fc.array(anyEntry, { maxLength: 6 }), absExec, (entries, exec) => {
        const dir = posix.dirname(exec);
        expect(servicePath([dir, ...entries].join(":"), exec)).toBe(
          servicePath(entries.join(":"), exec),
        );
      }),
      RUNS,
    );
  });

  it("is unchanged by interleaving entries that must be dropped", () => {
    fc.assert(
      fc.property(
        fc.array(absDir, { maxLength: 5 }),
        fc.array(droppedEntry, { maxLength: 5 }),
        anyExec,
        (keepers, junk, exec) => {
          const interleaved: string[] = [];
          const max = Math.max(keepers.length, junk.length);
          for (let i = 0; i < max; i += 1) {
            const bad = junk[i];
            if (bad !== undefined) interleaved.push(bad);
            const keeper = keepers[i];
            if (keeper !== undefined) interleaved.push(keeper);
          }
          expect(servicePath(interleaved.join(":"), exec)).toBe(
            servicePath(keepers.join(":"), exec),
          );
        },
      ),
      RUNS,
    );
  });

  it("drops a hostile entry rather than sanitizing it into the result", () => {
    fc.assert(
      fc.property(
        fc.array(absDir, { maxLength: 4 }),
        hostileEntry,
        fc.nat({ max: 4 }),
        absExec,
        (dirs, bad, at, exec) => {
          const entries = [...dirs];
          entries.splice(Math.min(at, entries.length), 0, bad);
          const stripped = bad.replace(new RegExp(HOSTILE.source, "g"), "");
          const result = split(servicePath(entries.join(":"), exec));
          expect(result).not.toContain(bad);
          expect(result).not.toContain(stripped);
          expect(servicePath(entries.join(":"), exec)).toBe(servicePath(dirs.join(":"), exec));
        },
      ),
      RUNS,
    );
  });

  it("keeps every clean absolute entry that was inherited", () => {
    fc.assert(
      fc.property(fc.array(absDir, { minLength: 1, maxLength: 6 }), anyExec, (dirs, exec) => {
        const result = split(servicePath(dirs.join(":"), exec));
        for (const dir of dirs) {
          expect(result).toContain(dir);
        }
      }),
      RUNS,
    );
  });

  it("preserves entries containing a space, which only quoting has to handle", () => {
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 3 }), absExec, (parts, exec) => {
        const spaced = `/${parts.join("/")}/with space`;
        const result = split(servicePath(spaced, exec));
        expect(result).toContain(spaced);
      }),
      RUNS,
    );
  });
});

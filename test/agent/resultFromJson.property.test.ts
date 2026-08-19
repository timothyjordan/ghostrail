import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resultFromJson } from "../../src/agent/failure.js";

/**
 * Property tests for `resultFromJson(stdout: string): string | undefined`.
 *
 * Oracle (spec only, TJ-1528):
 *   "Returns the trimmed non-empty `result` string of the whole text parsed as
 *    JSON, else of the last non-empty line parsed as JSON, else `undefined`.
 *    Never throws."
 *
 * Deliberately NOT asserted here, because the spec does not put them on this
 * function:
 *   - the 500-character bound plus trailing ellipsis (the spec attaches that to
 *     the reason produced by `describeSilentRun`, not to `resultFromJson`)
 *   - any preference between `stderr` and the envelope (that is
 *     `describeSilentRun` / `describeAgentFailure` territory)
 *
 * Recorded ambiguities (see the comments at each site):
 *   A1. "non-empty string `result`" could mean non-empty before trimming or
 *       after. A `result` of "   " reads either as `undefined` (empty once
 *       trimmed) or as "" (non-empty before trimming, trimmed on the way out).
 *       Generators below avoid whitespace-only `result` values so no property
 *       depends on the reading. Property 2 still pins the part both readings
 *       agree on: the return is never an empty or whitespace-only string.
 *   A2. "last non-empty line" does not say whether a whitespace-only line
 *       counts as empty. The trailing-blank-lines property is built so both
 *       readings give the same answer (the whole text still parses as JSON when
 *       only whitespace is appended, and rule 1 is tried first).
 *   A3. The spec does not say what happens when the whole text parses as a JSON
 *       object whose `result` is unusable but the last line would yield one
 *       (they are the same text in the single-envelope case, so no property
 *       here probes a disagreement between the two rules).
 */

const RUNS = 500;

/** A string that is guaranteed to be non-empty after trimming. */
const nonBlankString = fc.string().map((s) => (s.trim().length > 0 ? s : `${s}x`));

/** JSON values other than a usable string, for the `result` field. */
const unusableResult = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.array(fc.jsonValue(), { maxLength: 3 }),
  fc.dictionary(fc.string(), fc.jsonValue(), { maxKeys: 3 }),
);

/** Extra envelope fields, none of them named `result`. */
const otherFields = fc
  .dictionary(fc.string(), fc.jsonValue(), { maxKeys: 4 })
  .map((d) => {
    const { result: _dropped, ...rest } = d as Record<string, unknown>;
    return rest;
  });

/** A single line of noise: never blank, never containing a newline. */
const noiseLine = fc
  .string()
  .map((s) => s.replace(/[\r\n]/g, " "))
  .map((s) => (s.trim().length > 0 ? s : `${s}noise`));

/** Runs of whitespace that contain no newline, for building blank lines. */
const blankRun = fc.stringMatching(/^[ \t]{0,4}$/);

describe("resultFromJson — property: never throws", () => {
  it("returns rather than throws for arbitrary strings", () => {
    fc.assert(
      fc.property(fc.string(), (stdout) => {
        expect(() => resultFromJson(stdout)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it("returns rather than throws for truncated, malformed, and multi-line JSON-ish text", () => {
    const jsonish = fc
      .jsonValue()
      .map((v) => JSON.stringify(v))
      .chain((text) =>
        fc.oneof(
          fc.constant(text),
          // truncated
          fc.nat({ max: Math.max(0, text.length) }).map((n) => text.slice(0, n)),
          // corrupted in the middle
          fc.constant(text.replace(/[:,]/, "")),
          // wrapped in noise
          fc.tuple(fc.string(), fc.string()).map(([a, b]) => a + text + b),
          // several lines of it
          fc.constant(`${text}\n${text}\n\n`),
        ),
      );

    fc.assert(
      fc.property(jsonish, (stdout) => {
        expect(() => resultFromJson(stdout)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it("returns rather than throws when `result` is present but not a usable string", () => {
    fc.assert(
      fc.property(unusableResult, otherFields, (result, rest) => {
        const stdout = JSON.stringify({ ...rest, result });
        expect(() => resultFromJson(stdout)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });
});

describe("resultFromJson — property: the return value is undefined or a real string", () => {
  it("never returns an empty or whitespace-only string", () => {
    // Holds under either reading of ambiguity A1: whether a whitespace-only
    // `result` yields undefined or nothing at all, it must not come back as a
    // blank string, since the whole point is handing an operator something to
    // read.
    const anyStdout = fc.oneof(
      fc.string(),
      fc
        .jsonValue()
        .map((v) => JSON.stringify(v)),
      fc
        .array(fc.jsonValue(), { minLength: 1, maxLength: 4 })
        .map((vs) => vs.map((v) => JSON.stringify(v)).join("\n")),
      fc
        .record({ result: fc.oneof(fc.string(), unusableResult) })
        .map((o) => JSON.stringify(o)),
    );

    fc.assert(
      fc.property(anyStdout, (stdout) => {
        const out = resultFromJson(stdout);
        if (out === undefined) return;
        expect(typeof out).toBe("string");
        expect(out.length).toBeGreaterThan(0);
        expect(out.trim()).toBe(out);
        expect(out.trim().length).toBeGreaterThan(0);
      }),
      { numRuns: RUNS },
    );
  });
});

describe("resultFromJson — property: a whole-text envelope yields its trimmed result", () => {
  it("returns result.trim() for any JSON object carrying a non-blank string result", () => {
    fc.assert(
      fc.property(nonBlankString, otherFields, (result, rest) => {
        const stdout = JSON.stringify({ ...rest, result });
        expect(resultFromJson(stdout)).toBe(result.trim());
      }),
      { numRuns: RUNS },
    );
  });

  it("holds when the envelope is padded with surrounding whitespace", () => {
    // JSON.parse tolerates leading and trailing whitespace, so rule 1 still
    // applies and the answer must not move.
    fc.assert(
      fc.property(nonBlankString, blankRun, blankRun, (result, lead, tail) => {
        const stdout = `${lead}${JSON.stringify({ result })}${tail}`;
        expect(resultFromJson(stdout)).toBe(result.trim());
      }),
      { numRuns: RUNS },
    );
  });
});

describe("resultFromJson — property: trailing blank lines are irrelevant", () => {
  it("appending blank lines to a single-line envelope does not change the answer", () => {
    fc.assert(
      fc.property(
        nonBlankString,
        otherFields,
        fc.array(blankRun, { minLength: 1, maxLength: 5 }),
        (result, rest, blanks) => {
          const envelope = JSON.stringify({ ...rest, result });
          const padded = `${envelope}\n${blanks.join("\n")}`;
          expect(resultFromJson(padded)).toBe(resultFromJson(envelope));
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("appending blank lines to arbitrary single-line stdout does not change the answer", () => {
    // The invariant is about blank lines being ignorable, not about the text
    // being a valid envelope: `undefined` in, `undefined` out counts too.
    const singleLine = fc.string().map((s) => s.replace(/[\r\n]/g, " "));

    fc.assert(
      fc.property(
        singleLine,
        fc.array(blankRun, { minLength: 1, maxLength: 5 }),
        (line, blanks) => {
          const padded = `${line}\n${blanks.join("\n")}`;
          expect(resultFromJson(padded)).toBe(resultFromJson(line));
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe("resultFromJson — property: stream-json falls back to the last non-empty line", () => {
  it("reads the final envelope line out of JSONL preceded by noise", () => {
    fc.assert(
      fc.property(
        fc.array(noiseLine, { minLength: 1, maxLength: 4 }),
        nonBlankString,
        otherFields,
        (noise, result, rest) => {
          const envelope = JSON.stringify({ ...rest, result });
          const stdout = `${noise.join("\n")}\n${envelope}`;
          // Preconditions for rule 2 to be the rule under test: the whole text
          // must not itself parse as JSON.
          try {
            JSON.parse(stdout);
            return; // whole-text parse succeeded, not the case we are probing
          } catch {
            // expected: multi-line JSONL is not one JSON document
          }
          expect(resultFromJson(stdout)).toBe(result.trim());
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("still reads the final envelope line when blank lines trail it", () => {
    fc.assert(
      fc.property(
        fc.array(noiseLine, { minLength: 1, maxLength: 3 }),
        nonBlankString,
        fc.array(blankRun, { minLength: 1, maxLength: 3 }),
        (noise, result, blanks) => {
          const envelope = JSON.stringify({ result });
          const stdout = `${noise.join("\n")}\n${envelope}\n${blanks.join("\n")}`;
          try {
            JSON.parse(stdout);
            return;
          } catch {
            // expected
          }
          // Ambiguity A2: whether a whitespace-only trailing line counts as
          // "non-empty" cannot matter, because such a line carries no JSON
          // object and so cannot supply a result either way.
          expect(resultFromJson(stdout)).toBe(result.trim());
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe("resultFromJson — property: determinism and purity", () => {
  it("gives the same answer every time for the same input", () => {
    const anyStdout = fc.oneof(
      fc.string(),
      fc.jsonValue().map((v) => JSON.stringify(v)),
      fc
        .record({ result: fc.oneof(fc.string(), unusableResult) })
        .map((o) => JSON.stringify(o)),
      fc
        .array(fc.jsonValue(), { minLength: 1, maxLength: 4 })
        .map((vs) => vs.map((v) => JSON.stringify(v)).join("\n")),
    );

    fc.assert(
      fc.property(anyStdout, (stdout) => {
        const first = resultFromJson(stdout);
        expect(resultFromJson(stdout)).toBe(first);
        expect(resultFromJson(stdout)).toBe(first);
      }),
      { numRuns: RUNS },
    );
  });

  it("does not mutate or depend on call order across different inputs", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const aFirst = resultFromJson(a);
        const bAfterA = resultFromJson(b);
        const bFirst = resultFromJson(b);
        const aAfterB = resultFromJson(a);
        expect(aAfterB).toBe(aFirst);
        expect(bAfterA).toBe(bFirst);
      }),
      { numRuns: RUNS },
    );
  });
});

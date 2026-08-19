import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseAgentResult } from "../../src/agent/result.js";

/**
 * Property tests for `parseAgentResult`, written from the TJ-1528 spec and the
 * declared public surface only. The oracle below never asks "what does the
 * implementation do"; every assertion traces to a sentence in the spec:
 *
 *  - "Anything unparseable, missing a valid `status`, or missing the field its
 *    status requires is reported as a `failed` outcome describing the problem,
 *    so a malformed result never crashes the loop."  -> P1, P2
 *  - "a non-empty string `reason` is trimmed and carried on the outcome"  -> P3
 *  - "a `reason` that is absent, not a string, empty, or only whitespace is
 *    **omitted entirely** rather than carried as an empty string, so a consumer
 *    can test presence and get a truthful answer"  -> P4, P5
 *  - "No other status gains a `reason`, and adding one to a
 *    `done`/`blocked`/`failed` document changes nothing about how that document
 *    parses."  -> P6
 *  - "Determinism and purity. Same inputs always give the same output; no I/O."
 *    (stated for `describeSilentRun`; `parseAgentResult` is a pure parser on the
 *    same surface, so the same guarantee is asserted)  -> P7
 */

const STATUSES = ["done", "blocked", "failed", "noop"] as const;

/** JS-`trim`-empty whitespace. See the AMBIGUITY note on P4 about the exotics. */
const WHITESPACE_CHARS = [
  " ",
  "\t",
  "\n",
  "\r",
  "\f",
  "\v",
  " ",
  " ",
  " ",
  " ",
  " ",
  "　",
  "﻿",
];

/** Arbitrary strings, biased toward things that look like result documents. */
const anyString = fc.oneof(
  { weight: 3, arbitrary: fc.string() },
  { weight: 1, arbitrary: fc.string({ unit: "binary" }) },
  { weight: 1, arbitrary: fc.json() },
  {
    weight: 2,
    arbitrary: fc
      .record(
        {
          status: fc.oneof(
            fc.constantFrom(...STATUSES),
            fc.string(),
            fc.integer(),
            fc.constant(null),
          ),
          summary: fc.string(),
          questions: fc.string(),
          error: fc.string(),
          reason: fc.oneof(fc.string(), fc.integer(), fc.constant(null)),
          type: fc.string(),
        },
        { requiredKeys: [] },
      )
      .map((doc) => JSON.stringify(doc)),
  },
  // Truncated / mangled JSON: still just a string, still must not throw.
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.json(), fc.nat())
      .map(([text, cut]) => text.slice(0, cut % (text.length + 1))),
  },
);

/** Non-empty after trimming, i.e. the "carried" branch of the reason rule. */
const meaningfulString = fc.string().filter((s) => s.trim().length > 0);

/** Empty or whitespace-only, i.e. the "omitted entirely" branch. */
const blankString = fc.oneof(
  fc.constant(""),
  fc
    .array(fc.constantFrom(...WHITESPACE_CHARS), { minLength: 1, maxLength: 12 })
    .map((cs) => cs.join("")),
);

/** Values that are not strings at all. */
const nonStringValue = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true }),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.record({ text: fc.string() }),
);

/** Result documents that are valid for a status other than `noop`. */
const nonNoopDocument = fc.oneof(
  fc.record(
    { status: fc.constant("done"), summary: fc.string(), type: fc.string() },
    { requiredKeys: ["status", "summary"] },
  ),
  fc.record({ status: fc.constant("blocked"), questions: fc.string() }),
  fc.record({ status: fc.constant("failed"), error: fc.string() }),
);

function hasReasonKey(outcome: unknown): boolean {
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    Object.hasOwn(outcome as object, "reason")
  );
}

describe("parseAgentResult (property)", () => {
  it("P1: never throws, for any string input", () => {
    fc.assert(
      fc.property(anyString, (raw) => {
        expect(() => parseAgentResult(raw)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });

  it("P2: always returns one of the four declared statuses", () => {
    fc.assert(
      fc.property(anyString, (raw) => {
        const outcome = parseAgentResult(raw);
        expect(outcome).toBeTypeOf("object");
        expect(outcome).not.toBeNull();
        expect(STATUSES).toContain(outcome.status);
      }),
      { numRuns: 500 },
    );
  });

  it("P3: a noop document with a meaningful reason round-trips to that reason, trimmed", () => {
    fc.assert(
      fc.property(meaningfulString, (reason) => {
        const outcome = parseAgentResult(JSON.stringify({ status: "noop", reason }));
        expect(outcome.status).toBe("noop");
        // "a non-empty string `reason` is trimmed and carried on the outcome"
        expect(outcome).toMatchObject({ reason: reason.trim() });
      }),
      { numRuns: 300 },
    );
  });

  it("P4: a reason that trims to empty leaves the noop with no reason property at all", () => {
    // AMBIGUITY: the spec says such a reason is "omitted entirely ... so a
    // consumer can test presence and get a truthful answer". Read strictly,
    // that means the key is absent, not present-and-undefined; both satisfy
    // `outcome.reason === undefined` but only absence satisfies `in`/hasOwn.
    // Asserted as absence, which is the stronger and (per "test presence")
    // intended reading. Also AMBIGUOUS: which characters count as
    // "only whitespace". This uses JS `String.prototype.trim`'s notion, which
    // includes NBSP, BOM, and the Unicode space separators, because the spec
    // pairs trimming and whitespace-rejection as one rule.
    fc.assert(
      fc.property(blankString, (reason) => {
        const outcome = parseAgentResult(JSON.stringify({ status: "noop", reason }));
        expect(outcome.status).toBe("noop");
        expect(hasReasonKey(outcome)).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("P5: a non-string or absent reason leaves the noop with no reason property at all", () => {
    fc.assert(
      fc.property(nonStringValue, (reason) => {
        const outcome = parseAgentResult(JSON.stringify({ status: "noop", reason }));
        expect(outcome.status).toBe("noop");
        expect(hasReasonKey(outcome)).toBe(false);
      }),
      { numRuns: 300 },
    );

    // "A result document of {"status":"noop"} stays a valid noop with no reason"
    const bare = parseAgentResult(JSON.stringify({ status: "noop" }));
    expect(bare.status).toBe("noop");
    expect(hasReasonKey(bare)).toBe(false);
  });

  it("P6: adding a reason to a done/blocked/failed document never changes the parse", () => {
    fc.assert(
      fc.property(
        nonNoopDocument,
        fc.oneof(meaningfulString, blankString, nonStringValue),
        (doc, reason) => {
          const without = parseAgentResult(JSON.stringify(doc));
          const with_ = parseAgentResult(JSON.stringify({ ...doc, reason }));
          // "changes nothing about how that document parses" -> structurally
          // identical, including that no `reason` key appears.
          expect(with_).toStrictEqual(without);
          expect(hasReasonKey(with_)).toBe(false);
        },
      ),
      { numRuns: 400 },
    );
  });

  it("P7: parsing is deterministic and pure for any input", () => {
    fc.assert(
      fc.property(anyString, (raw) => {
        expect(parseAgentResult(raw)).toStrictEqual(parseAgentResult(raw));
      }),
      { numRuns: 500 },
    );
  });
});

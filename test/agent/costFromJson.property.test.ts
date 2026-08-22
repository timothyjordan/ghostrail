/**
 * Property tests for `costFromJson`, derived from the TJ-1570 spec only.
 *
 * Spec claims under test:
 * - Reads `total_cost_usd` out of the agent's output envelope: the whole text
 *   first (`--output-format json`), else the last non-empty line
 *   (`stream-json`, JSONL with the final envelope last).
 * - Returns the number when it is finite and zero or more. `0` is a reported
 *   cost, never a miss.
 * - Returns undefined when the field is absent, is not a number, or is NaN,
 *   infinite, or negative.
 * - Never throws, for any input string.
 * - Reads only `total_cost_usd`; no other field affects its answer.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { costFromJson } from "../../src/agent/failure.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

/** Keys that can sit beside the cost without being the cost. */
const otherKey = fc
  .string({ minLength: 1, maxLength: 8 })
  .filter((k) => k !== "total_cost_usd" && k !== "__proto__");

const jsonScalar = fc.oneof(
  fc.string(),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.constant(null),
);

/** A bag of unrelated envelope fields, e.g. `result`, `type`, `session_id`. */
const otherFields = fc.dictionary(otherKey, jsonScalar, { maxKeys: 4 });

/** Finite costs of zero or more, including the extremes of the range. */
const validCost = fc
  .oneof(
    { weight: 6, arbitrary: fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }) },
    {
      weight: 4,
      arbitrary: fc.constantFrom(
        0,
        Number.MIN_VALUE,
        Number.EPSILON,
        1e-9,
        0.0001,
        1.5,
        1e6,
        Number.MAX_VALUE,
      ),
    },
  )
  // -0 serializes as "0"; normalize so the assertion is about magnitude.
  .map((n) => (n === 0 ? 0 : n));

/** Strictly negative finite costs. */
const negativeCost = fc
  .oneof(
    {
      weight: 6,
      arbitrary: fc.double({
        min: -1e6,
        max: 0,
        maxExcluded: true,
        noNaN: true,
        noDefaultInfinity: true,
      }),
    },
    {
      weight: 4,
      arbitrary: fc.constantFrom(-Number.MIN_VALUE, -1e-9, -0.01, -1, -1e6, -Number.MAX_VALUE),
    },
  )
  .filter((n) => n < 0);

/** Anything JSON can hold that is not a number. */
const nonNumberCost = fc.oneof(
  fc.string(),
  // Numeric-looking strings are the sharp edge: still not a number.
  fc.constantFrom("0", "1.5", "1e3", " 2 ", "NaN", "Infinity"),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 3 }),
  fc.record({ usd: fc.integer({ min: 0, max: 5 }) }),
);

const envelopeText = (fields: Record<string, unknown>, cost: unknown): string =>
  JSON.stringify({ ...fields, total_cost_usd: cost });

/** JSONL prefix lines: valid envelope chatter that carries no cost. */
const prefixLines = fc.array(
  otherFields.map((f) => JSON.stringify(f)),
  {
    minLength: 1,
    maxLength: 4,
  },
);

describe("costFromJson (property)", () => {
  it("returns a finite, non-negative total_cost_usd from whole-text JSON", () => {
    fc.assert(
      fc.property(otherFields, validCost, (fields, cost) => {
        expect(costFromJson(envelopeText(fields, cost))).toBe(cost);
      }),
      RUNS,
    );
  });

  it("treats a cost of exactly 0 as a reported cost, never as missing", () => {
    fc.assert(
      fc.property(otherFields, (fields) => {
        const got = costFromJson(envelopeText(fields, 0));
        expect(got).not.toBeUndefined();
        expect(got).toBe(0);
      }),
      RUNS,
    );
  });

  it("returns undefined for a negative cost", () => {
    fc.assert(
      fc.property(otherFields, negativeCost, (fields, cost) => {
        expect(costFromJson(envelopeText(fields, cost))).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined when total_cost_usd is not a number", () => {
    fc.assert(
      fc.property(otherFields, nonNumberCost, (fields, cost) => {
        expect(costFromJson(envelopeText(fields, cost))).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined when the field is absent, whatever else the envelope holds", () => {
    fc.assert(
      fc.property(otherFields, (fields) => {
        expect(costFromJson(JSON.stringify(fields))).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined for an infinite cost written as an out-of-range literal", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 309, max: 400 }),
        fc.boolean(),
        fc.integer({ min: 1, max: 9 }),
        (exp, negative, mantissa) => {
          const literal = `${negative ? "-" : ""}${mantissa}e${exp}`;
          // Sanity: this literal really is non-finite once parsed.
          expect(Number.isFinite(Number(literal))).toBe(false);
          expect(costFromJson(`{"result":"ok","total_cost_usd":${literal}}`)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("reads the cost from the last non-empty line of JSONL output", () => {
    fc.assert(
      fc.property(prefixLines, otherFields, validCost, (prefix, fields, cost) => {
        const text = [...prefix, envelopeText(fields, cost)].join("\n");
        expect(costFromJson(text)).toBe(cost);
      }),
      RUNS,
    );
  });

  it("still finds the final JSONL envelope past trailing empty lines", () => {
    fc.assert(
      fc.property(
        prefixLines,
        otherFields,
        validCost,
        fc.integer({ min: 1, max: 3 }),
        (prefix, fields, cost, blanks) => {
          const text = [...prefix, envelopeText(fields, cost)].join("\n") + "\n".repeat(blanks);
          expect(costFromJson(text)).toBe(cost);
        },
      ),
      RUNS,
    );
  });

  it("tolerates whitespace around a whole-text JSON envelope", () => {
    fc.assert(
      fc.property(otherFields, validCost, (fields, cost) => {
        expect(costFromJson(`\n  ${envelopeText(fields, cost)}\n`)).toBe(cost);
      }),
      RUNS,
    );
  });

  it("reads only total_cost_usd: other fields never change the answer", () => {
    fc.assert(
      fc.property(otherFields, fc.oneof(validCost, negativeCost, nonNumberCost), (fields, cost) => {
        expect(costFromJson(envelopeText(fields, cost))).toStrictEqual(
          costFromJson(envelopeText({}, cost)),
        );
      }),
      RUNS,
    );
  });

  it("never throws, for any input string", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.string({ unit: "binary" }),
          fc.string({
            unit: fc.constantFrom("{", "}", '"', ":", ",", "\n", " ", "0", "e"),
            maxLength: 40,
          }),
          fc.json(),
          fc.array(fc.json(), { maxLength: 4 }).map((ls) => ls.join("\n")),
          fc.constantFrom(
            "",
            "\n",
            "   ",
            "{",
            "null",
            "[]",
            '"total_cost_usd"',
            '{"total_cost_usd":}',
            "not json at all",
          ),
        ),
        (text) => {
          expect(() => costFromJson(text)).not.toThrow();
        },
      ),
      RUNS,
    );
  });

  it("returns undefined whenever the text cannot mention total_cost_usd at all", () => {
    fc.assert(
      fc.property(
        fc
          .oneof(fc.string(), fc.json(), fc.string({ unit: "binary" }))
          .filter((s) => !s.includes("total_cost_usd")),
        (text) => {
          expect(costFromJson(text)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("is pure: the same input always yields the same answer", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          otherFields.chain((f) =>
            fc.oneof(validCost, negativeCost, nonNumberCost).map((c) => envelopeText(f, c)),
          ),
          fc.string(),
          fc.json(),
        ),
        (text) => {
          expect(costFromJson(text)).toStrictEqual(costFromJson(text));
        },
      ),
      RUNS,
    );
  });
});

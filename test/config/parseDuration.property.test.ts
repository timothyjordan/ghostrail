import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDuration } from "../../src/config/duration.js";

/**
 * Property-based tests for `parseDuration`.
 *
 * The oracle below is derived ONLY from the spec (specText + facade):
 *
 *  - Accept a whole POSITIVE integer (>= 1, so "0s" is invalid) followed by
 *    exactly ONE unit suffix: `s` (1000 ms), `m` (60_000 ms), `h` (3_600_000 ms).
 *  - Surrounding whitespace is ignored (trim), otherwise no extra characters.
 *  - Unit matching is case-sensitive.
 *  - Anything else -> null. Never throws. Result is null or a positive integer.
 *
 * No implementation source was read to build this oracle.
 */

// Fixed configuration for determinism.
const RUNS = { seed: 424242, numRuns: 500 } as const;

const MULTIPLIER: Record<"s" | "m" | "h", number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
};
const UNITS = ["s", "m", "h"] as const;

// Whitespace characters that `String.prototype.trim` treats as trimmable.
const WHITESPACE = [" ", "\t", "\n", "\r", "\f", "\v"] as const;
const wsArb = fc
  .array(fc.constantFrom(...WHITESPACE), { minLength: 0, maxLength: 5 })
  .map((chars) => chars.join(""));

describe("parseDuration (property-based)", () => {
  // 1. Canonical valid input maps n + unit to n * multiplier.
  it("maps `${n}${unit}` to n times the unit multiplier", () => {
    fc.assert(
      fc.property(
        // Keep n * 3_600_000 well within Number.MAX_SAFE_INTEGER.
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom(...UNITS),
        (n, unit) => {
          const expected = n * MULTIPLIER[unit];
          expect(parseDuration(`${n}${unit}`)).toBe(expected);
        },
      ),
      RUNS,
    );
  });

  // 2. The three example anchors from the spec hold exactly.
  it("matches the spec's worked examples", () => {
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("30m")).toBe(1_800_000);
    expect(parseDuration("2h")).toBe(7_200_000);
    expect(parseDuration("1s")).toBe(1000);
  });

  // 3. Surrounding whitespace never changes the result.
  it("ignores leading/trailing whitespace", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom(...UNITS),
        wsArb,
        wsArb,
        (n, unit, lead, trail) => {
          const core = `${n}${unit}`;
          const padded = `${lead}${core}${trail}`;
          expect(parseDuration(padded)).toBe(parseDuration(core));
        },
      ),
      RUNS,
    );
  });

  // 4. Global invariant: for ANY string, the result is null or a positive
  //    integer, and the call never throws.
  it("always returns null or a positive integer and never throws", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        let result: number | null;
        expect(() => {
          result = parseDuration(input);
        }).not.toThrow();
        // @ts-expect-error result is assigned inside the callback above.
        const value = result;
        if (value !== null) {
          expect(typeof value).toBe("number");
          expect(Number.isInteger(value)).toBe(true);
          expect(value).toBeGreaterThan(0);
        }
      }),
      RUNS,
    );
  });

  // 5. Any string whose trimmed form does not end in a valid (lowercase) unit
  //    suffix has no valid unit and must yield null.
  it("returns null when there is no valid unit suffix", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const trimmed = input.trim();
        const last = trimmed.length > 0 ? trimmed[trimmed.length - 1] : "";
        const hasUnitSuffix = last === "s" || last === "m" || last === "h";
        if (!hasUnitSuffix) {
          expect(parseDuration(input)).toBeNull();
        }
      }),
      RUNS,
    );
  });

  // 6. Unit matching is case-sensitive: a valid number with an uppercased unit
  //    is invalid.
  it("rejects uppercase units (case-sensitive)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom("S", "M", "H"),
        (n, upper) => {
          expect(parseDuration(`${n}${upper}`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  // 7. Unknown single-letter unit suffixes are invalid.
  it("rejects unknown unit letters", () => {
    const knownLower = new Set(["s", "m", "h"]);
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        // Any ASCII letter that is not a known lowercase unit.
        fc
          .integer({ min: 0, max: 51 })
          .map(
            (i) =>
              i < 26
                ? String.fromCharCode(65 + i) // A-Z
                : String.fromCharCode(97 + (i - 26)), // a-z
          )
          .filter((c) => !knownLower.has(c)),
        (n, letter) => {
          expect(parseDuration(`${n}${letter}`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  // 8. Zero and negative magnitudes are rejected even with a valid unit.
  it("rejects zero and negative magnitudes", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.constantFrom(...UNITS), (n, unit) => {
        expect(parseDuration(`0${unit}`)).toBeNull();
        expect(parseDuration(`-${n}${unit}`)).toBeNull();
      }),
      RUNS,
    );
  });

  // 9. Decimal (non-integer) magnitudes are rejected.
  it("rejects decimal magnitudes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 999 }),
        fc.constantFrom(...UNITS),
        (whole, frac, unit) => {
          expect(parseDuration(`${whole}.${frac}${unit}`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  // 10. A bare number (no unit) and a bare unit (no number) are both invalid.
  it("rejects bare numbers and bare units", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.constantFrom(...UNITS), (n, unit) => {
        expect(parseDuration(`${n}`)).toBeNull();
        expect(parseDuration(unit)).toBeNull();
      }),
      RUNS,
    );
  });

  // 11. Extra characters break the grammar: internal whitespace ("30 m"),
  //     multi-char suffixes ("30ms"), and multiple units ("1h30m").
  it("rejects extra characters and multiple units", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (a, b) => {
          expect(parseDuration(`${a} s`)).toBeNull();
          expect(parseDuration(`${a} m`)).toBeNull();
          expect(parseDuration(`${a}ms`)).toBeNull();
          expect(parseDuration(`${a}h${b}m`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  // 12. Empty and whitespace-only strings are invalid.
  it("rejects empty and whitespace-only strings", () => {
    expect(parseDuration("")).toBeNull();
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...WHITESPACE), { minLength: 1, maxLength: 8 }),
        (chars) => {
          expect(parseDuration(chars.join(""))).toBeNull();
        },
      ),
      RUNS,
    );
  });
});

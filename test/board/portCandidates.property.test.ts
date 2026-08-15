import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { PORT_FALLBACK_ATTEMPTS, portCandidates } from "../../src/board/port.js";
import { at } from "../support/at.js";

/** The top of the port range, per the spec: "no entry exceeds 65535". */
const MAX_PORT = 65535;

/**
 * Starts spanning the whole valid range, the ceiling neighbourhood where
 * truncation happens, and values above the ceiling where the spec requires an
 * empty array.
 */
const startArb = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 0, max: MAX_PORT }) },
  { weight: 3, arbitrary: fc.integer({ min: MAX_PORT - 40, max: MAX_PORT }) },
  { weight: 2, arbitrary: fc.integer({ min: MAX_PORT + 1, max: 200_000 }) },
);

/** Attempts including zero and negatives, plus counts past the fallback size. */
const attemptsArb = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 0, max: 64 }) },
  { weight: 2, arbitrary: fc.integer({ min: -64, max: 0 }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(0, 1, -1, PORT_FALLBACK_ATTEMPTS, PORT_FALLBACK_ATTEMPTS + 1, 500),
  },
);

/** The length the spec requires: `attempts` entries, clamped by the ceiling. */
function expectedLength(start: number, attempts: number): number {
  if (attempts <= 0) return 0;
  if (start > MAX_PORT) return 0;
  const room = MAX_PORT - start + 1;
  return Math.min(attempts, room);
}

describe("portCandidates (property)", () => {
  it("never proposes a port above the top of the range", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        for (const port of portCandidates(start, attempts)) {
          expect(port).toBeLessThanOrEqual(MAX_PORT);
        }
      }),
    );
  });

  it("returns min(attempts, room to the ceiling) entries, clamped at zero", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        expect(portCandidates(start, attempts)).toHaveLength(expectedLength(start, attempts));
      }),
    );
  });

  it("never returns more entries than attempts requested, for any integer start", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.integer({ min: -100, max: 500 }),
        (start, attempts) => {
          const result = portCandidates(start, attempts);
          expect(result.length).toBeLessThanOrEqual(Math.max(0, attempts));
        },
      ),
    );
  });

  it("increases strictly by exactly one between consecutive entries", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        const result = portCandidates(start, attempts);
        for (let i = 1; i < result.length; i += 1) {
          expect(at(result, i) - at(result, i - 1)).toBe(1);
        }
      }),
    );
  });

  it("begins at start whenever the result is non-empty", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        const result = portCandidates(start, attempts);
        if (result.length > 0) {
          expect(result[0]).toBe(start);
        }
      }),
    );
  });

  it("yields only integers", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        for (const port of portCandidates(start, attempts)) {
          expect(Number.isInteger(port)).toBe(true);
        }
      }),
    );
  });

  it("returns an array and never throws for any integer inputs", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
          fc.integer({ min: -100, max: 100 }),
          fc.constantFrom(
            0,
            -1,
            1,
            MAX_PORT,
            MAX_PORT + 1,
            Number.MAX_SAFE_INTEGER,
            Number.MIN_SAFE_INTEGER,
          ),
        ),
        fc.oneof(
          fc.integer({ min: -1000, max: 1000 }),
          fc.constantFrom(0, -1, 1, PORT_FALLBACK_ATTEMPTS),
        ),
        (start, attempts) => {
          let result: number[] | undefined;
          expect(() => {
            result = portCandidates(start, attempts);
          }).not.toThrow();
          expect(Array.isArray(result)).toBe(true);
        },
      ),
    );
  });

  it("is pure: equal results across calls, in distinct array instances", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        const first = portCandidates(start, attempts);
        const second = portCandidates(start, attempts);

        expect(first).toEqual(second);
        expect(first).not.toBe(second);
      }),
    );
  });

  it("is unaffected by mutation of a previously returned array", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, (start, attempts) => {
        const baseline = portCandidates(start, attempts);
        const snapshot = [...baseline];

        const victim = portCandidates(start, attempts);
        victim.push(-1);
        victim.reverse();
        victim.length = 0;

        expect(portCandidates(start, attempts)).toEqual(snapshot);
      }),
    );
  });

  it("does not mutate its numeric arguments or leak shared state across differing calls", () => {
    fc.assert(
      fc.property(startArb, attemptsArb, attemptsArb, (start, a, b) => {
        const expectedA = expectedLength(start, a);
        const expectedB = expectedLength(start, b);

        const firstA = portCandidates(start, a);
        const firstB = portCandidates(start, b);
        const secondA = portCandidates(start, a);

        expect(firstA).toHaveLength(expectedA);
        expect(firstB).toHaveLength(expectedB);
        expect(secondA).toEqual(firstA);
      }),
    );
  });
});

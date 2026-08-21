import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stopTimeoutSeconds } from "../../src/service/unit.js";

/**
 * Oracle: the spec for `ghostrail start / stop / status` (TJ-1545), section
 * `stopTimeoutSeconds`:
 *
 *   1. "Returns the timeout in seconds plus 300 seconds of headroom"
 *   2. "Never returns less than 600"
 *   3. "Rounds up, so a fractional second never truncates into an early kill"
 *
 * Together: max(600, ceil(timeoutMs / 1000) + 300).
 *
 * All properties are stated in the direction that matters: too short is the
 * failure that SIGKILLs a live agent run.
 */

const HEADROOM = 300;
const FLOOR = 600;

/** Whole millisecond timeouts, from zero to a week. */
const wholeMs = fc.integer({ min: 0, max: 7 * 24 * 60 * 60 * 1000 });

/** Fractional millisecond timeouts, so the rounding rule gets exercised. */
const fractionalMs = fc.double({
  min: 0,
  max: 7 * 24 * 60 * 60 * 1000,
  noNaN: true,
  noDefaultInfinity: true,
});

const anyMs = fc.oneof(wholeMs, fractionalMs);

describe("stopTimeoutSeconds properties: the shape of the answer", () => {
  it("never throws for any non-negative finite millisecond timeout", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(() => stopTimeoutSeconds(ms)).not.toThrow();
      }),
      { numRuns: 1000 },
    );
  });

  it("is always an integer", () => {
    // TimeoutStopSec cannot carry a fraction of a second.
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(Number.isInteger(stopTimeoutSeconds(ms))).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it("is always finite", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(Number.isFinite(stopTimeoutSeconds(ms))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});

describe("stopTimeoutSeconds properties: the floor", () => {
  it("is never less than 600", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBeGreaterThanOrEqual(FLOOR);
      }),
      { numRuns: 1000 },
    );
  });

  it("is exactly 600 for every timeout at or below the point the floor binds", () => {
    // The raw formula reaches 600 at 300_000ms, so everything below is floored.
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 300_000 }), (ms) => {
        expect(stopTimeoutSeconds(ms)).toBe(FLOOR);
      }),
      { numRuns: 500 },
    );
  });
});

describe("stopTimeoutSeconds properties: headroom and rounding", () => {
  it("is always strictly greater than the input converted to seconds", () => {
    // The headroom means the stop timeout always outlasts the agent timeout,
    // never merely matches it.
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBeGreaterThan(ms / 1000);
      }),
      { numRuns: 1000 },
    );
  });

  it("is at least the full headroom above the input, never truncated below it", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBeGreaterThanOrEqual(ms / 1000 + HEADROOM);
      }),
      { numRuns: 1000 },
    );
  });

  it("rounds up rather than away: it never overshoots the formula by a whole second", () => {
    // Bounds the other side, so "always long enough" cannot be satisfied by
    // simply returning something enormous.
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBeLessThan(Math.max(FLOOR, ms / 1000 + HEADROOM) + 1);
      }),
      { numRuns: 500 },
    );
  });

  it("equals max(600, ceil(ms / 1000) + 300) exactly", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBe(Math.max(FLOOR, Math.ceil(ms / 1000) + HEADROOM));
      }),
      { numRuns: 1000 },
    );
  });

  it("drops the floor and follows the formula once the timeout is large enough", () => {
    fc.assert(
      fc.property(fc.integer({ min: 300_001, max: 7 * 24 * 60 * 60 * 1000 }), (ms) => {
        expect(stopTimeoutSeconds(ms)).toBe(Math.ceil(ms / 1000) + HEADROOM);
      }),
      { numRuns: 500 },
    );
  });
});

describe("stopTimeoutSeconds properties: monotonicity and determinism", () => {
  it("never decreases as the agent timeout increases", () => {
    fc.assert(
      fc.property(anyMs, anyMs, (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];

        expect(stopTimeoutSeconds(hi)).toBeGreaterThanOrEqual(stopTimeoutSeconds(lo));
      }),
      { numRuns: 1000 },
    );
  });

  it("gives the same answer for the same input every time", () => {
    fc.assert(
      fc.property(anyMs, (ms) => {
        expect(stopTimeoutSeconds(ms)).toBe(stopTimeoutSeconds(ms));
      }),
      { numRuns: 500 },
    );
  });
});

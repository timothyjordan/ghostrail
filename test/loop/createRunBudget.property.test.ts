import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createRunBudget } from "../../src/loop/budget.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

/** A cap the spec calls live: a positive finite number. */
const positiveCap = fc.double({ min: 0.01, max: 10_000, noNaN: true, noDefaultInfinity: true });

/** A cap the spec says disables the cap entirely. */
const deadCap = fc.oneof(
  fc.constant(0),
  fc.constant(-0),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.double({ min: -10_000, max: -0.01, noNaN: true, noDefaultInfinity: true }),
);

/** An assumption the spec accepts: a finite number of zero or more. */
const validAssumed = fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true });

/** An assumption the spec says contributes nothing to the total. */
const invalidAssumed = fc.oneof(
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.double({ min: -100, max: -0.01, noNaN: true, noDefaultInfinity: true }),
);

/** A cost the spec calls measured: a finite number of zero or more, `0` included. */
const measuredCost = fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true });

/** A cost the spec says must be treated exactly as `undefined`. */
const unmeasuredCost: fc.Arbitrary<number | undefined> = fc.oneof(
  fc.constant<number | undefined>(undefined),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.double({ min: -100, max: -0.01, noNaN: true, noDefaultInfinity: true }),
);

const anyCost: fc.Arbitrary<number | undefined> = fc.oneof(measuredCost, unmeasuredCost);

/** Sums of doubles have no order or precision guarantee in the spec. */
function closeEnough(actual: number, expected: number): void {
  const tolerance = 1e-6 * Math.max(1, Math.abs(expected));
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

describe("createRunBudget (property)", () => {
  it("starts at zero spent, zero unmeasured, and not exhausted for a positive finite cap", () => {
    fc.assert(
      fc.property(positiveCap, fc.oneof(validAssumed, invalidAssumed), (cap, assumed) => {
        const budget = createRunBudget(cap, assumed);
        expect(budget.spentUsd()).toBe(0);
        expect(budget.unmeasured()).toBe(0);
        expect(budget.exhausted()).toBe(false);
      }),
      RUNS,
    );
  });

  it("adds a measured cost to the total exactly and never counts it as unmeasured", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(measuredCost, { maxLength: 30 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          for (const cost of costs) budget.charge(cost);
          let expected = 0;
          for (const cost of costs) expected += cost;
          closeEnough(budget.spentUsd(), expected);
          expect(budget.unmeasured()).toBe(0);
        },
      ),
      RUNS,
    );
  });

  it("charges the assumption for every undefined, negative, NaN, or infinite cost and counts it", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(unmeasuredCost, { maxLength: 30 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          for (const cost of costs) budget.charge(cost);
          closeEnough(budget.spentUsd(), assumed * costs.length);
          expect(budget.unmeasured()).toBe(costs.length);
        },
      ),
      RUNS,
    );
  });

  it("never treats a missing cost as zero when the assumption is positive", () => {
    fc.assert(
      fc.property(
        positiveCap,
        fc.double({ min: 0.01, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 1, max: 20 }),
        (cap, assumed, times) => {
          const budget = createRunBudget(cap, assumed);
          for (let i = 0; i < times; i += 1) budget.charge(undefined);
          expect(budget.spentUsd()).toBeGreaterThan(0);
          expect(budget.unmeasured()).toBe(times);
        },
      ),
      RUNS,
    );
  });

  it("adds nothing for an assumption that is not a finite number of zero or more, but still counts it", () => {
    fc.assert(
      fc.property(
        positiveCap,
        invalidAssumed,
        fc.array(unmeasuredCost, { minLength: 1, maxLength: 20 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          for (const cost of costs) budget.charge(cost);
          expect(budget.spentUsd()).toBe(0);
          expect(budget.unmeasured()).toBe(costs.length);
        },
      ),
      RUNS,
    );
  });

  it("mixes measured and unmeasured charges into one total and one unmeasured count", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(anyCost, { maxLength: 30 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          let expectedSpent = 0;
          let expectedUnmeasured = 0;
          for (const cost of costs) {
            budget.charge(cost);
            if (cost === undefined || !Number.isFinite(cost) || cost < 0) {
              expectedSpent += assumed;
              expectedUnmeasured += 1;
            } else {
              expectedSpent += cost;
            }
          }
          closeEnough(budget.spentUsd(), expectedSpent);
          expect(budget.unmeasured()).toBe(expectedUnmeasured);
        },
      ),
      RUNS,
    );
  });

  it("keeps spentUsd monotonic across any sequence of charges", () => {
    fc.assert(
      fc.property(
        fc.oneof(positiveCap, deadCap),
        fc.oneof(validAssumed, invalidAssumed),
        fc.array(anyCost, { maxLength: 40 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          let previous = budget.spentUsd();
          expect(previous).toBe(0);
          for (const cost of costs) {
            budget.charge(cost);
            const now = budget.spentUsd();
            expect(now).toBeGreaterThanOrEqual(previous);
            previous = now;
          }
        },
      ),
      RUNS,
    );
  });

  it("keeps unmeasured monotonic and never counts a measured cost", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(anyCost, { maxLength: 40 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          let previous = budget.unmeasured();
          for (const cost of costs) {
            budget.charge(cost);
            const now = budget.unmeasured();
            const measured = cost !== undefined && Number.isFinite(cost) && cost >= 0;
            expect(now).toBe(measured ? previous : previous + 1);
            previous = now;
          }
        },
      ),
      RUNS,
    );
  });

  it("reports exhausted exactly when the total charged has reached the cap", () => {
    // Whole-dollar amounts so the running total is exact and the boundary is unambiguous.
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 0, max: 50 }),
        fc.array(fc.integer({ min: 0, max: 40 }), { maxLength: 20 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          let total = 0;
          expect(budget.exhausted()).toBe(false);
          for (const cost of costs) {
            budget.charge(cost);
            total += cost;
            expect(budget.spentUsd()).toBe(total);
            expect(budget.exhausted()).toBe(total >= cap);
          }
        },
      ),
      RUNS,
    );
  });

  it("is exhausted when spending lands exactly on the cap", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 8 }),
        (cap, parts) => {
          const budget = createRunBudget(cap, 0);
          const each = cap / parts;
          for (let i = 0; i < parts - 1; i += 1) {
            budget.charge(each);
            expect(budget.exhausted()).toBe(false);
          }
          budget.charge(cap - each * (parts - 1));
          // Not exact equality. Splitting a cap into fractional charges and
          // adding them back need not land on it: cap 1 in 7 parts accumulates
          // to 0.9999999999999999. The spec pins no summation order or
          // precision, so the real claims are that the total is the cap to
          // within float error, and that `exhausted()` agrees with the total it
          // actually holds. The exact boundary is pinned deterministically in
          // the adversarial suite, where the amounts are representable.
          expect(budget.spentUsd()).toBeCloseTo(cap, 9);
          expect(budget.exhausted()).toBe(budget.spentUsd() >= cap);
        },
      ),
      RUNS,
    );
  });

  it("is not exhausted while the total charged is strictly below the cap", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 500 }),
        fc.array(fc.integer({ min: 0, max: 500 }), { maxLength: 15 }),
        (cap, raw) => {
          let total = 0;
          const budget = createRunBudget(cap, 0);
          for (const value of raw) {
            const room = cap - 1 - total;
            if (room <= 0) break;
            const cost = value % (room + 1);
            budget.charge(cost);
            total += cost;
            expect(total).toBeLessThan(cap);
            expect(budget.exhausted()).toBe(false);
          }
        },
      ),
      RUNS,
    );
  });

  it("keeps exhausted sticky: once true, no further charge makes it false", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.oneof(validAssumed, invalidAssumed),
        fc.array(anyCost, { maxLength: 30 }),
        (cap, assumed, tail) => {
          const budget = createRunBudget(cap, assumed);
          budget.charge(cap);
          expect(budget.exhausted()).toBe(true);
          for (const cost of tail) {
            budget.charge(cost);
            expect(budget.exhausted()).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });

  it("never becomes exhausted when the cap is zero, negative, NaN, or infinite", () => {
    fc.assert(
      fc.property(
        deadCap,
        fc.oneof(validAssumed, invalidAssumed),
        fc.array(anyCost, { maxLength: 30 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          expect(budget.exhausted()).toBe(false);
          for (const cost of costs) {
            budget.charge(cost);
            expect(budget.exhausted()).toBe(false);
          }
          budget.charge(Number.MAX_VALUE);
          expect(budget.exhausted()).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("gives each budget its own independent state", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(anyCost, { minLength: 1, maxLength: 20 }),
        (cap, assumed, costs) => {
          const charged = createRunBudget(cap, assumed);
          const untouched = createRunBudget(cap, assumed);
          for (const cost of costs) charged.charge(cost);
          expect(untouched.spentUsd()).toBe(0);
          expect(untouched.unmeasured()).toBe(0);
          expect(untouched.exhausted()).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("leaves the other budget untouched when two are interleaved", () => {
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(measuredCost, { maxLength: 20 }),
        fc.array(measuredCost, { maxLength: 20 }),
        (cap, assumed, left, right) => {
          const a = createRunBudget(cap, assumed);
          const b = createRunBudget(cap, assumed);
          const rounds = Math.max(left.length, right.length);
          for (let i = 0; i < rounds; i += 1) {
            const l = left[i];
            const r = right[i];
            if (l !== undefined) a.charge(l);
            if (r !== undefined) b.charge(r);
          }
          let expectedA = 0;
          for (const cost of left) expectedA += cost;
          let expectedB = 0;
          for (const cost of right) expectedB += cost;
          closeEnough(a.spentUsd(), expectedA);
          closeEnough(b.spentUsd(), expectedB);
        },
      ),
      RUNS,
    );
  });

  it("never throws from charge, exhausted, spentUsd, or unmeasured for any numeric input", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          positiveCap,
          deadCap,
          fc.constant(Number.MIN_VALUE),
          fc.constant(Number.MAX_VALUE),
        ),
        fc.oneof(validAssumed, invalidAssumed, fc.constant(Number.MAX_VALUE)),
        fc.array(fc.oneof(anyCost, fc.constant(Number.MAX_VALUE), fc.constant(-0)), {
          maxLength: 30,
        }),
        (cap, assumed, costs) => {
          expect(() => {
            const budget = createRunBudget(cap, assumed);
            for (const cost of costs) {
              budget.charge(cost);
              budget.exhausted();
              budget.spentUsd();
              budget.unmeasured();
            }
          }).not.toThrow();
        },
      ),
      RUNS,
    );
  });

  it("never throws when charged a value that is not a number at all", () => {
    const junk = fc.oneof(
      fc.constant(null),
      fc.constant("1.25"),
      fc.constant(""),
      fc.constant(true),
      fc.constant({}),
      fc.constant([]),
      fc.string({ maxLength: 8 }),
    );
    fc.assert(
      fc.property(
        positiveCap,
        validAssumed,
        fc.array(junk, { maxLength: 20 }),
        (cap, assumed, values) => {
          const budget = createRunBudget(cap, assumed);
          expect(() => {
            for (const value of values) {
              budget.charge(value as unknown as number | undefined);
              budget.exhausted();
              budget.spentUsd();
              budget.unmeasured();
            }
          }).not.toThrow();
          expect(Number.isFinite(budget.spentUsd())).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("reports a total and a count that are always finite non-negative numbers", () => {
    fc.assert(
      fc.property(
        fc.oneof(positiveCap, deadCap),
        fc.oneof(validAssumed, invalidAssumed),
        fc.array(anyCost, { maxLength: 30 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          for (const cost of costs) budget.charge(cost);
          const spent = budget.spentUsd();
          const count = budget.unmeasured();
          expect(Number.isFinite(spent)).toBe(true);
          expect(spent).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(count)).toBe(true);
          expect(count).toBeGreaterThanOrEqual(0);
          expect(count).toBeLessThanOrEqual(costs.length);
        },
      ),
      RUNS,
    );
  });

  it("answers the same way when a query is repeated without an intervening charge", () => {
    fc.assert(
      fc.property(
        fc.oneof(positiveCap, deadCap),
        fc.oneof(validAssumed, invalidAssumed),
        fc.array(anyCost, { maxLength: 20 }),
        (cap, assumed, costs) => {
          const budget = createRunBudget(cap, assumed);
          for (const cost of costs) budget.charge(cost);
          const spent = budget.spentUsd();
          const count = budget.unmeasured();
          const done = budget.exhausted();
          for (let i = 0; i < 3; i += 1) {
            expect(budget.spentUsd()).toBe(spent);
            expect(budget.unmeasured()).toBe(count);
            expect(budget.exhausted()).toBe(done);
          }
        },
      ),
      RUNS,
    );
  });

  it("charges a cost of exactly zero as a measurement, not as a missing cost", () => {
    fc.assert(
      fc.property(
        positiveCap,
        fc.double({ min: 0.01, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 1, max: 20 }),
        (cap, assumed, times) => {
          const budget = createRunBudget(cap, assumed);
          for (let i = 0; i < times; i += 1) budget.charge(0);
          expect(budget.spentUsd()).toBe(0);
          expect(budget.unmeasured()).toBe(0);
          expect(budget.exhausted()).toBe(false);
        },
      ),
      RUNS,
    );
  });
});

import { describe, expect, it } from "vitest";

import { createRunBudget } from "../../src/loop/budget.js";

/**
 * Adversarial tests for `createRunBudget`, written from the spec only.
 *
 * The contract under test:
 *   createRunBudget(capUsd: number, assumedUsd: number): RunBudget
 *   RunBudget = { exhausted(): boolean; charge(costUsd: number | undefined): void;
 *                 spentUsd(): number; unmeasured(): number }
 */

/** Charge a value the declared signature forbids, without a non-null assertion. */
function chargeUnchecked(
  budget: { charge(costUsd: number | undefined): void },
  value: unknown,
): void {
  const looseCharge = budget.charge.bind(budget) as (costUsd: unknown) => void;
  looseCharge(value);
}

/** Build a budget with a cap/assumption the declared signature forbids. */
function createUnchecked(capUsd: unknown, assumedUsd: unknown): ReturnType<typeof createRunBudget> {
  const looseCreate = createRunBudget as unknown as (
    capUsd: unknown,
    assumedUsd: unknown,
  ) => ReturnType<typeof createRunBudget>;
  return looseCreate(capUsd, assumedUsd);
}

const NON_FINITE_COSTS: ReadonlyArray<readonly [string, number]> = [
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["-Infinity", Number.NEGATIVE_INFINITY],
];

const NEGATIVE_COSTS: ReadonlyArray<readonly [string, number]> = [
  ["-0.01", -0.01],
  ["-1", -1],
  ["-1000", -1000],
];

const DISABLING_CAPS: ReadonlyArray<readonly [string, number]> = [
  ["0", 0],
  ["-0", -0],
  ["-1", -1],
  ["-0.0001", -0.0001],
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["-Infinity", Number.NEGATIVE_INFINITY],
];

describe("createRunBudget: initial state", () => {
  it("starts spentUsd() and unmeasured() at zero", () => {
    const budget = createRunBudget(5, 1);

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(0);
  });

  it("is not exhausted before anything is charged, for any positive finite cap", () => {
    const caps = [Number.MIN_VALUE, 1e-12, 0.01, 1, 5, 1000, Number.MAX_VALUE];

    for (const cap of caps) {
      const budget = createRunBudget(cap, 1);
      expect(budget.exhausted(), `cap ${String(cap)} should not start exhausted`).toBe(false);
    }
  });

  it("does not change state when only queried", () => {
    const budget = createRunBudget(5, 1);

    budget.exhausted();
    budget.spentUsd();
    budget.unmeasured();
    budget.exhausted();

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(0);
    expect(budget.exhausted()).toBe(false);
  });
});

describe("createRunBudget: charging a measured cost", () => {
  it("adds the reported cost to the running total", () => {
    const budget = createRunBudget(10, 4);

    budget.charge(1.25);
    expect(budget.spentUsd()).toBeCloseTo(1.25, 10);

    budget.charge(2.5);
    expect(budget.spentUsd()).toBeCloseTo(3.75, 10);
  });

  it("must not count a measured cost in unmeasured()", () => {
    const budget = createRunBudget(10, 4);

    budget.charge(1);
    budget.charge(0.5);
    budget.charge(0);

    expect(budget.unmeasured()).toBe(0);
  });

  it("treats a cost of exactly 0 as a reported cost, not as a missing one", () => {
    const budget = createRunBudget(10, 4);

    budget.charge(0);

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(0);
    expect(budget.exhausted()).toBe(false);
  });

  it("distinguishes a reported zero from an unreported cost", () => {
    const reportedZero = createRunBudget(10, 4);
    const unreported = createRunBudget(10, 4);

    reportedZero.charge(0);
    unreported.charge(undefined);

    expect(reportedZero.spentUsd()).toBe(0);
    expect(reportedZero.unmeasured()).toBe(0);

    expect(unreported.spentUsd()).toBeCloseTo(4, 10);
    expect(unreported.unmeasured()).toBe(1);
  });

  it("charges a negative zero as zero, measured", () => {
    const budget = createRunBudget(10, 4);

    budget.charge(-0);

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(0);
  });
});

describe("createRunBudget: charging an unreported cost", () => {
  it("charge(undefined) adds assumedUsd and increments unmeasured()", () => {
    const budget = createRunBudget(10, 2.5);

    budget.charge(undefined);

    expect(budget.spentUsd()).toBeCloseTo(2.5, 10);
    expect(budget.unmeasured()).toBe(1);
  });

  it("must not treat a missing cost as zero", () => {
    const budget = createRunBudget(10, 3);

    budget.charge(undefined);

    expect(budget.spentUsd()).not.toBe(0);
    expect(budget.spentUsd()).toBeCloseTo(3, 10);
  });

  it("counts every unreported run in unmeasured()", () => {
    const budget = createRunBudget(100, 1);

    budget.charge(undefined);
    budget.charge(undefined);
    budget.charge(undefined);

    expect(budget.unmeasured()).toBe(3);
    expect(budget.spentUsd()).toBeCloseTo(3, 10);
  });

  it.each(NEGATIVE_COSTS)("treats a negative cost (%s) as undefined", (_label, cost) => {
    const budget = createRunBudget(100, 2);

    budget.charge(cost);

    expect(budget.spentUsd()).toBeCloseTo(2, 10);
    expect(budget.unmeasured()).toBe(1);
  });

  it.each(NON_FINITE_COSTS)("treats a non-finite cost (%s) as undefined", (_label, cost) => {
    const budget = createRunBudget(100, 2);

    budget.charge(cost);

    expect(Number.isFinite(budget.spentUsd())).toBe(true);
    expect(budget.spentUsd()).toBeCloseTo(2, 10);
    expect(budget.unmeasured()).toBe(1);
  });

  it("a single non-finite cost must not poison the running total", () => {
    const budget = createRunBudget(100, 1);

    budget.charge(2);
    budget.charge(Number.NaN);
    budget.charge(3);

    expect(Number.isFinite(budget.spentUsd())).toBe(true);
    expect(budget.spentUsd()).toBeCloseTo(6, 10);
    expect(budget.unmeasured()).toBe(1);
  });

  it("a negative cost must not refund the budget", () => {
    const budget = createRunBudget(100, 0);
    budget.charge(10);
    const before = budget.spentUsd();

    budget.charge(-5);

    expect(budget.spentUsd()).toBeGreaterThanOrEqual(before);
  });
});

describe("createRunBudget: exhausted()", () => {
  it("becomes true when the total lands exactly on the cap", () => {
    const budget = createRunBudget(5, 1);

    budget.charge(2.5);
    expect(budget.exhausted()).toBe(false);

    budget.charge(2.5);
    expect(budget.spentUsd()).toBe(5);
    expect(budget.exhausted()).toBe(true);
  });

  it("becomes true when a single charge lands exactly on the cap", () => {
    const budget = createRunBudget(5, 1);

    budget.charge(5);

    expect(budget.exhausted()).toBe(true);
  });

  it("becomes true once the total exceeds the cap", () => {
    const budget = createRunBudget(5, 1);

    budget.charge(6);

    expect(budget.exhausted()).toBe(true);
  });

  it("stays false just below the cap", () => {
    const budget = createRunBudget(5, 1);

    budget.charge(4.75);

    expect(budget.exhausted()).toBe(false);
  });

  it("is reached by assumptions as well as measurements", () => {
    const budget = createRunBudget(4, 2);

    budget.charge(undefined);
    expect(budget.exhausted()).toBe(false);

    budget.charge(undefined);
    expect(budget.exhausted()).toBe(true);
  });

  it("an agent that reports no cost must not silently disable the cap", () => {
    const budget = createRunBudget(3, 1);

    for (let i = 0; i < 10; i += 1) {
      budget.charge(undefined);
    }

    expect(budget.exhausted()).toBe(true);
    expect(budget.unmeasured()).toBe(10);
  });

  it("is sticky: no later charge makes it false again", () => {
    const budget = createRunBudget(2, 1);

    budget.charge(2);
    expect(budget.exhausted()).toBe(true);

    const laterCharges: ReadonlyArray<number | undefined> = [
      0,
      -0,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      undefined,
      1,
    ];

    for (const cost of laterCharges) {
      budget.charge(cost);
      expect(budget.exhausted(), `still exhausted after charging ${String(cost)}`).toBe(true);
    }
  });

  it("is sticky when reached by assumption", () => {
    const budget = createRunBudget(1, 1);

    budget.charge(undefined);
    expect(budget.exhausted()).toBe(true);

    budget.charge(-50);
    budget.charge(0);

    expect(budget.exhausted()).toBe(true);
  });

  it("a cap at the smallest positive value is reached by any real spend", () => {
    const budget = createRunBudget(Number.MIN_VALUE, 0.5);

    expect(budget.exhausted()).toBe(false);

    budget.charge(0.01);

    expect(budget.exhausted()).toBe(true);
  });
});

describe("createRunBudget: a cap that is not a positive finite number disables the cap", () => {
  it.each(DISABLING_CAPS)("cap %s never makes exhausted() true", (_label, cap) => {
    const budget = createUnchecked(cap, 1);

    expect(budget.exhausted()).toBe(false);

    budget.charge(1_000_000);
    expect(budget.exhausted()).toBe(false);

    budget.charge(undefined);
    expect(budget.exhausted()).toBe(false);

    budget.charge(Number.MAX_VALUE);
    expect(budget.exhausted()).toBe(false);

    for (let i = 0; i < 50; i += 1) {
      budget.charge(1e9);
    }
    expect(budget.exhausted()).toBe(false);
  });

  it("a disabled cap still tracks spend and unmeasured runs", () => {
    const budget = createUnchecked(0, 2);

    budget.charge(3);
    budget.charge(undefined);

    expect(budget.spentUsd()).toBeCloseTo(5, 10);
    expect(budget.unmeasured()).toBe(1);
    expect(budget.exhausted()).toBe(false);
  });
});

describe("createRunBudget: an assumption that is not a finite number of zero or more", () => {
  const badAssumptions: ReadonlyArray<readonly [string, number]> = [
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["-1", -1],
    ["-0.5", -0.5],
  ];

  it.each(badAssumptions)(
    "assumed %s contributes nothing to the total but still counts as unmeasured",
    (_label, assumed) => {
      const budget = createUnchecked(10, assumed);

      budget.charge(undefined);

      expect(budget.spentUsd()).toBe(0);
      expect(budget.unmeasured()).toBe(1);
      expect(budget.exhausted()).toBe(false);
    },
  );

  it.each(badAssumptions)(
    "a bad assumption (%s) must not poison a later measured total",
    (_label, assumed) => {
      const budget = createUnchecked(10, assumed);

      budget.charge(undefined);
      budget.charge(2);

      expect(Number.isFinite(budget.spentUsd())).toBe(true);
      expect(budget.spentUsd()).toBeCloseTo(2, 10);
      expect(budget.unmeasured()).toBe(1);
    },
  );

  it("an assumption of exactly 0 contributes zero and still counts as unmeasured", () => {
    const budget = createRunBudget(10, 0);

    budget.charge(undefined);

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(1);
  });
});

describe("createRunBudget: monotonicity", () => {
  it("spentUsd() never decreases across a mixed sequence of charges", () => {
    const budget = createRunBudget(50, 1.5);
    const sequence: ReadonlyArray<number | undefined> = [
      0,
      1,
      undefined,
      -3,
      Number.NaN,
      2.25,
      Number.POSITIVE_INFINITY,
      undefined,
      -0,
      0.75,
      Number.NEGATIVE_INFINITY,
      -1e9,
      4,
    ];

    let previous = budget.spentUsd();
    for (const cost of sequence) {
      budget.charge(cost);
      const current = budget.spentUsd();
      expect(current, `spent decreased after charging ${String(cost)}`).toBeGreaterThanOrEqual(
        previous,
      );
      expect(Number.isFinite(current)).toBe(true);
      previous = current;
    }
  });

  it("spentUsd() never decreases across many pseudo-random charges", () => {
    const budget = createRunBudget(1e9, 0.75);
    const pool: ReadonlyArray<number | undefined> = [
      undefined,
      0,
      -0,
      0.01,
      1,
      -1,
      12.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1e-9,
      -1e9,
    ];

    let seed = 1337;
    let previous = budget.spentUsd();

    for (let i = 0; i < 500; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const index = Math.abs(seed) % pool.length;
      const cost = pool[index];
      budget.charge(cost);

      const current = budget.spentUsd();
      expect(current).toBeGreaterThanOrEqual(previous);
      expect(Number.isFinite(current)).toBe(true);
      previous = current;
    }

    expect(budget.unmeasured()).toBeGreaterThan(0);
  });

  it("unmeasured() never decreases", () => {
    const budget = createRunBudget(1000, 1);
    const sequence: ReadonlyArray<number | undefined> = [
      1,
      undefined,
      2,
      Number.NaN,
      3,
      undefined,
      -1,
    ];

    let previous = budget.unmeasured();
    for (const cost of sequence) {
      budget.charge(cost);
      const current = budget.unmeasured();
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }

    expect(budget.unmeasured()).toBe(4);
  });

  it("unmeasured() equals the number of charges that were not finite non-negative numbers", () => {
    const budget = createRunBudget(1e9, 1);
    const measured: ReadonlyArray<number> = [0, 0.5, 3, 100];
    const unmeasuredInputs: ReadonlyArray<number | undefined> = [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -2,
    ];

    for (const cost of measured) {
      budget.charge(cost);
    }
    for (const cost of unmeasuredInputs) {
      budget.charge(cost);
    }

    expect(budget.unmeasured()).toBe(unmeasuredInputs.length);
    expect(budget.spentUsd()).toBeCloseTo(103.5 + unmeasuredInputs.length * 1, 10);
  });
});

describe("createRunBudget: independence", () => {
  it("gives each budget its own state", () => {
    const first = createRunBudget(5, 1);
    const second = createRunBudget(5, 1);

    first.charge(5);
    first.charge(undefined);

    expect(first.exhausted()).toBe(true);
    expect(second.exhausted()).toBe(false);
    expect(second.spentUsd()).toBe(0);
    expect(second.unmeasured()).toBe(0);
  });

  it("does not share state between budgets with different caps", () => {
    const budgets = [createRunBudget(1, 1), createRunBudget(10, 1), createRunBudget(100, 1)];

    const middle = budgets[1];
    expect(middle).not.toBeUndefined();
    if (middle === undefined) {
      return;
    }
    middle.charge(10);

    const first = budgets[0];
    const last = budgets[2];
    expect(first).not.toBeUndefined();
    expect(last).not.toBeUndefined();
    if (first === undefined || last === undefined) {
      return;
    }

    expect(first.spentUsd()).toBe(0);
    expect(first.exhausted()).toBe(false);
    expect(middle.exhausted()).toBe(true);
    expect(last.spentUsd()).toBe(0);
    expect(last.exhausted()).toBe(false);
  });
});

describe("createRunBudget: must not throw", () => {
  it("accepts any charge value without throwing", () => {
    const budget = createRunBudget(5, 1);
    const hostile: ReadonlyArray<unknown> = [
      undefined,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      0,
      1,
      "3",
      "",
      "not a number",
      {},
      [],
      [1],
      true,
      false,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_VALUE,
      Number.MIN_VALUE,
    ];

    for (const value of hostile) {
      expect(
        () => {
          chargeUnchecked(budget, value);
        },
        `charge(${String(value)}) threw`,
      ).not.toThrow();
      expect(() => budget.exhausted()).not.toThrow();
      expect(() => budget.spentUsd()).not.toThrow();
      expect(() => budget.unmeasured()).not.toThrow();
    }

    expect(Number.isFinite(budget.spentUsd())).toBe(true);
  });

  it("constructs without throwing for hostile cap and assumption values", () => {
    const values: ReadonlyArray<unknown> = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      0,
      undefined,
      null,
      "five",
    ];

    for (const cap of values) {
      for (const assumed of values) {
        expect(
          () => {
            const budget = createUnchecked(cap, assumed);
            budget.charge(undefined);
            budget.charge(1);
            budget.exhausted();
            budget.spentUsd();
            budget.unmeasured();
          },
          `createRunBudget(${String(cap)}, ${String(assumed)}) threw`,
        ).not.toThrow();
      }
    }
  });

  it("keeps spentUsd() finite and non-negative after hostile input", () => {
    const budget = createUnchecked(Number.NaN, Number.NaN);

    chargeUnchecked(budget, "abc");
    chargeUnchecked(budget, null);
    chargeUnchecked(budget, {});
    budget.charge(undefined);
    budget.charge(2);

    const spent = budget.spentUsd();
    expect(Number.isFinite(spent)).toBe(true);
    expect(spent).toBeGreaterThanOrEqual(0);
  });
});

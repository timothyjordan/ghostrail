import { describe, expect, it } from "vitest";
import { createRunBudget } from "../../src/loop/budget.js";

/**
 * Spec under test: specs/unlimited-guardrail-budget.spec.md (TJ-1581).
 *
 * `createRunBudget` accepts the literal `"unlimited"` for either argument, in
 * addition to the numeric contract already covered by
 * test/loop/createRunBudget.{property,adversarial}.test.ts.
 */
describe('createRunBudget: capUsd = "unlimited"', () => {
  it("never exhausts across a whole batch of charges, however large", () => {
    const budget = createRunBudget("unlimited", 3);

    expect(budget.exhausted()).toBe(false);
    for (let i = 0; i < 200; i += 1) {
      budget.charge(50); // any one of these would exhaust a finite $5 cap many times over
      expect(budget.exhausted()).toBe(false);
    }
    expect(budget.spentUsd()).toBeGreaterThan(0);
  });

  it("never exhausts even when every run is unmeasured", () => {
    const budget = createRunBudget("unlimited", 3);

    for (let i = 0; i < 50; i += 1) {
      budget.charge(undefined);
    }

    expect(budget.exhausted()).toBe(false);
    expect(budget.unmeasured()).toBe(50);
  });

  it("still tracks spend and unmeasured runs while uncapped", () => {
    const budget = createRunBudget("unlimited", 2);

    budget.charge(10);
    budget.charge(undefined);

    expect(budget.spentUsd()).toBeCloseTo(12, 10);
    expect(budget.unmeasured()).toBe(1);
    expect(budget.exhausted()).toBe(false);
  });
});

describe('createRunBudget: assumedUsd = "unlimited"', () => {
  it("charges $0 for an unreported cost, not an arbitrary number", () => {
    const budget = createRunBudget(100, "unlimited");

    budget.charge(undefined);

    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(1);
  });

  it("still counts every unreported run as unmeasured", () => {
    const budget = createRunBudget(100, "unlimited");

    for (let i = 0; i < 5; i += 1) budget.charge(undefined);

    expect(budget.unmeasured()).toBe(5);
    expect(budget.spentUsd()).toBe(0);
  });

  it("documented gap: an unmeasured run does not count toward a finite run cap", () => {
    const budget = createRunBudget(10, "unlimited");

    for (let i = 0; i < 100; i += 1) budget.charge(undefined);

    expect(budget.exhausted()).toBe(false);
    expect(budget.spentUsd()).toBe(0);
  });

  it("a measured cost is still charged in full", () => {
    const budget = createRunBudget(10, "unlimited");

    budget.charge(4);

    expect(budget.spentUsd()).toBe(4);
    expect(budget.unmeasured()).toBe(0);
  });
});

describe("createRunBudget: both unlimited", () => {
  it("never exhausts and charges $0 for unmeasured runs", () => {
    const budget = createRunBudget("unlimited", "unlimited");

    for (let i = 0; i < 100; i += 1) budget.charge(undefined);

    expect(budget.exhausted()).toBe(false);
    expect(budget.spentUsd()).toBe(0);
    expect(budget.unmeasured()).toBe(100);
  });
});

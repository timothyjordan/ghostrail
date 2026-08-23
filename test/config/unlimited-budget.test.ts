import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * Spec under test: specs/unlimited-guardrail-budget.spec.md (TJ-1581).
 *
 * `guardrails.budget_usd_per_item` and `guardrails.max_cost_usd_per_run` each
 * accept the literal string `"unlimited"` in addition to a positive finite
 * number; everything else that used to be rejected (0, negatives, `inf`,
 * non-numeric strings) is still rejected the same way.
 */

function configWithGuardrails(guardrailsBody: string): string {
  return `[factory]
name = "ghostrail"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "prompts/fix-bug.md"

[guardrails]
${guardrailsBody}
`;
}

describe("unlimited guardrail budgets: accepted", () => {
  it('accepts budget_usd_per_item = "unlimited"', () => {
    const result = parseConfig(configWithGuardrails('budget_usd_per_item = "unlimited"'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.budgetUsdPerItem).toBe("unlimited");
    // The other guardrail keeps its ordinary default.
    expect(result.value.guardrails.maxCostUsdPerRun).toBe(5);
  });

  it('accepts max_cost_usd_per_run = "unlimited"', () => {
    const result = parseConfig(configWithGuardrails('max_cost_usd_per_run = "unlimited"'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.maxCostUsdPerRun).toBe("unlimited");
    expect(result.value.guardrails.budgetUsdPerItem).toBe(3);
  });

  it("accepts both guardrails unlimited at once", () => {
    const result = parseConfig(
      configWithGuardrails('budget_usd_per_item = "unlimited"\nmax_cost_usd_per_run = "unlimited"'),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.budgetUsdPerItem).toBe("unlimited");
    expect(result.value.guardrails.maxCostUsdPerRun).toBe("unlimited");
  });

  it("still parses a finite value for either key", () => {
    const result = parseConfig(
      configWithGuardrails("budget_usd_per_item = 10\nmax_cost_usd_per_run = 20"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.budgetUsdPerItem).toBe(10);
    expect(result.value.guardrails.maxCostUsdPerRun).toBe(20);
  });
});

describe("unlimited guardrail budgets: still rejected", () => {
  const badValues = ["0", "-1", "-3.5", "inf", "-inf", '"abc"', '"unlimited "'];

  it.each(badValues)("rejects budget_usd_per_item = %s", (value) => {
    const result = parseConfig(configWithGuardrails(`budget_usd_per_item = ${value}`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.budget_usd_per_item")).toBe(true);
  });

  it.each(badValues)("rejects max_cost_usd_per_run = %s", (value) => {
    const result = parseConfig(configWithGuardrails(`max_cost_usd_per_run = ${value}`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.max_cost_usd_per_run")).toBe(true);
  });

  it("falls back to the default (not unlimited) when the key is simply omitted", () => {
    const result = parseConfig(configWithGuardrails("max_items_per_run = 2"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.budgetUsdPerItem).toBe(3);
    expect(result.value.guardrails.maxCostUsdPerRun).toBe(5);
  });
});

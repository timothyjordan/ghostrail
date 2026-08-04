import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * Baseline valid config mirroring the shipped self-host `ghostrail.toml`. The
 * `[guardrails]` table below has NO `concurrency` line; the helper injects one
 * when a value is supplied. This keeps the oracle rooted in the spec (an
 * optional positive `concurrency` under `[guardrails]`, defaulting to 1) rather
 * than the parser implementation.
 */
const BASE_GUARDRAILS = `max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"`;

function configWithGuardrails(guardrailsBody: string): string {
  return `[factory]
name = "ghostrail"
base_branch = "main"

[source]
kind = "linear"
project = "TJ"
eligible = { state = "Todo", label = "factory", unassigned = true }

[agent]
kind = "claude-code"
prompt = "prompts/fix-bug.md"

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm test:unit"]

[guardrails]
${guardrailsBody}

[output]
open_pr = true
auto_merge = false
`;
}

/** Baseline `[guardrails]` body, optionally with a `concurrency = <n>` line. */
function guardrailsBody(concurrency?: number): string {
  return concurrency === undefined
    ? BASE_GUARDRAILS
    : `${BASE_GUARDRAILS}\nconcurrency = ${concurrency}`;
}

describe("guardrails.concurrency", () => {
  it("parses an explicit concurrency = 4", () => {
    const result = parseConfig(configWithGuardrails(guardrailsBody(4)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.concurrency).toBe(4);
  });

  it("defaults concurrency to 1 when omitted", () => {
    const result = parseConfig(configWithGuardrails(guardrailsBody()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.concurrency).toBe(1);
  });

  it("still parses other guardrail fields when concurrency is present", () => {
    const result = parseConfig(configWithGuardrails(guardrailsBody(2)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.maxItemsPerRun).toBe(2);
    expect(result.value.guardrails.budgetUsdPerItem).toBe(5);
    expect(result.value.guardrails.concurrency).toBe(2);
  });

  it("still parses other guardrail fields when concurrency is omitted", () => {
    const result = parseConfig(configWithGuardrails(guardrailsBody()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.maxItemsPerRun).toBe(2);
    expect(result.value.guardrails.budgetUsdPerItem).toBe(5);
    expect(result.value.guardrails.concurrency).toBe(1);
  });

  it("leaves the rest of the config intact alongside concurrency", () => {
    const result = parseConfig(configWithGuardrails(guardrailsBody(3)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.factory.name).toBe("ghostrail");
    expect(result.value.output.autoMerge).toBe(false);
    expect(result.value.guardrails.concurrency).toBe(3);
  });
});

import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_FAILURES,
  DEFAULT_MAX_TRANSIENT_FAILURES,
  DEFAULT_RETRY_BACKOFF_CAP_MS,
  DEFAULT_RETRY_BACKOFF_MS,
  parseConfig,
} from "../../src/config/index.js";

// Written from specs/failing-item-backoff.spec.md's guardrails list, not from
// the parser implementation.

const BASE_GUARDRAILS = `max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"`;

function configWithGuardrails(guardrailsBody: string): string {
  return `[factory]
name = "ghostrail"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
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

describe("guardrails retry fields", () => {
  it("default to the documented values when omitted", () => {
    const result = parseConfig(configWithGuardrails(BASE_GUARDRAILS));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.maxFailures).toBe(DEFAULT_MAX_FAILURES);
    expect(result.value.guardrails.maxTransientFailures).toBe(DEFAULT_MAX_TRANSIENT_FAILURES);
    expect(result.value.guardrails.retryBackoffMs).toBe(DEFAULT_RETRY_BACKOFF_MS);
    expect(result.value.guardrails.retryBackoffCapMs).toBe(DEFAULT_RETRY_BACKOFF_CAP_MS);
  });

  it("parses explicit max_failures and max_transient_failures", () => {
    const body = `${BASE_GUARDRAILS}\nmax_failures = 7\nmax_transient_failures = 9`;
    const result = parseConfig(configWithGuardrails(body));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.maxFailures).toBe(7);
    expect(result.value.guardrails.maxTransientFailures).toBe(9);
  });

  it("parses retry_backoff and retry_backoff_cap as durations", () => {
    const body = `${BASE_GUARDRAILS}\nretry_backoff = "5m"\nretry_backoff_cap = "2h"`;
    const result = parseConfig(configWithGuardrails(body));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.retryBackoffMs).toBe(5 * 60_000);
    expect(result.value.guardrails.retryBackoffCapMs).toBe(2 * 3_600_000);
  });

  it("rejects a non-duration retry_backoff", () => {
    const body = `${BASE_GUARDRAILS}\nretry_backoff = "soon"`;
    const result = parseConfig(configWithGuardrails(body));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.retry_backoff")).toBe(true);
  });

  it("rejects a zero max_failures", () => {
    const body = `${BASE_GUARDRAILS}\nmax_failures = 0`;
    const result = parseConfig(configWithGuardrails(body));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.max_failures")).toBe(true);
  });
});

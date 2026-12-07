import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * A valid baseline ghostrail config with NO `[triage]` table, modeled on the
 * shipped `ghostrail.toml` / `templates/<name>/ghostrail.toml` (note `[source]` uses
 * `team = "..."`). Tests append a `[triage]` block onto this to exercise the
 * optional triage stage in isolation.
 */
const BASELINE = `
[factory]
name = "triagetest"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/fix-bug.md"

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm test:unit"]

[guardrails]
max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"

[output]
open_pr = true
auto_merge = false
`;

/** Return the baseline config, optionally with a `[triage]` block appended. */
function withTriage(block?: string): string {
  return block ? `${BASELINE}\n${block}\n` : BASELINE;
}

describe("optional [triage] config table", () => {
  it("is undefined when the [triage] table is absent, and the rest parses ok", () => {
    const result = parseConfig(withTriage());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triage).toBeUndefined();
    // The rest of the config parses normally.
    expect(result.value.factory.name).toBe("triagetest");
    expect(result.value.source.team).toBe("TJ");
  });

  it("is populated with the prompt and parsed eligible when present", () => {
    const result = parseConfig(
      withTriage(
        `[triage]
prompt = "prompts/triage.md"
eligible = { state = "Todo", label = "triage", assignee = "unassigned" }`,
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triage).toBeDefined();
    expect(result.value.triage?.prompt).toBe("prompts/triage.md");
    // eligible is parsed like the [source].eligible filter.
    expect(result.value.triage?.eligible.state).toBe("Todo");
    expect(result.value.triage?.eligible.labels).toEqual(["triage"]);
    expect(result.value.triage?.eligible.assignee).toBe("unassigned");
  });

  it("parses a triage eligible label array and a specific assignee", () => {
    const result = parseConfig(
      withTriage(
        `[triage]
prompt = "prompts/decompose.md"
eligible = { label = ["triage", "epic"], assignee = "me" }`,
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triage?.prompt).toBe("prompts/decompose.md");
    expect(result.value.triage?.eligible.labels).toEqual(["triage", "epic"]);
    expect(result.value.triage?.eligible.assignee).toBe("me");
  });

  it("fails with an error at `triage.prompt` when prompt is missing", () => {
    const result = parseConfig(
      withTriage(
        `[triage]
eligible = { state = "Todo", label = "triage", assignee = "unassigned" }`,
      ),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "triage.prompt")).toBe(true);
  });
});

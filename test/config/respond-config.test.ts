import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * A valid baseline config with NO `[respond]` block. Mirrors the shape of
 * `ghostrail.toml` / `examples/*.ghostrail.toml`: `[source]` uses `team = "..."`.
 * `[respond]` (and `[triage]`) are optional, so this parses on its own.
 */
const BASELINE = `
[factory]
name = "respond-spec"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/resolve-issue.md"
allowed_tools = ["Read", "Edit", "Write", "Bash", "Grep", "Glob"]

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm test:unit"]

[guardrails]
max_items_per_run = 3
budget_usd_per_item = 3
timeout = "30m"
max_cost_usd_per_run = 5
claim_ttl = "2h"

[output]
open_pr = true
auto_merge = false
`;

/**
 * Build a config string. With no argument, omits `[respond]` entirely. Given a
 * string, appends a `[respond]` block with that `prompt`. Given `null`, appends
 * a `[respond]` block that has no `prompt` key.
 */
function withRespond(prompt?: string | null): string {
  if (prompt === undefined) return BASELINE;
  if (prompt === null) return `${BASELINE}\n[respond]\n`;
  return `${BASELINE}\n[respond]\nprompt = ${JSON.stringify(prompt)}\n`;
}

describe("the optional [respond] config table", () => {
  it("is undefined when [respond] is absent (rest still parses ok)", () => {
    const result = parseConfig(withRespond());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond).toBeUndefined();
  });

  it("carries { prompt } when [respond] is present with a prompt", () => {
    const result = parseConfig(withRespond("prompts/respond.md"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond).toEqual({ prompt: "prompts/respond.md" });
    expect(result.value.respond?.prompt).toBe("prompts/respond.md");
  });

  it("errors at respond.prompt when [respond] is present but prompt is missing", () => {
    const result = parseConfig(withRespond(null));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "respond.prompt")).toBe(true);
  });
});

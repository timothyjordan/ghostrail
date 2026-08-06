import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * Build a valid baseline ghostrail.toml, optionally including `branch_prefix`
 * and/or `commit_type` under `[output]`. The oracle for these two fields comes
 * from the spec: `branch_prefix` -> `output.branchPrefix` (default "ghostrail"),
 * `commit_type` -> `output.commitType` (default "chore"). Existing `[output]`
 * booleans still parse: open_pr -> openPr, draft, auto_merge -> autoMerge.
 */
function baselineConfig(opts: { branchPrefix?: string; commitType?: string } = {}): string {
  const outputLines = ["open_pr = true", "draft = false", "auto_merge = false"];
  if (opts.branchPrefix !== undefined) {
    outputLines.push(`branch_prefix = "${opts.branchPrefix}"`);
  }
  if (opts.commitType !== undefined) {
    outputLines.push(`commit_type = "${opts.commitType}"`);
  }

  return `
[factory]
name = "test-factory"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/resolve-issue.md"

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm test:unit"]

[guardrails]
max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"

[output]
${outputLines.join("\n")}
`;
}

describe("[output] branch_prefix / commit_type", () => {
  it("baseline config (sanity) parses", () => {
    const result = parseConfig(baselineConfig());
    expect(result.ok).toBe(true);
  });

  it('defaults branchPrefix to "ghostrail" and commitType to "chore" when omitted', () => {
    const result = parseConfig(baselineConfig());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.branchPrefix).toBe("ghostrail");
    expect(result.value.output.commitType).toBe("chore");
  });

  it("round-trips explicit branch_prefix and commit_type to camelCase fields", () => {
    const result = parseConfig(baselineConfig({ branchPrefix: "bot", commitType: "fix" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.branchPrefix).toBe("bot");
    expect(result.value.output.commitType).toBe("fix");
  });

  it("round-trips branch_prefix independently (commit_type still defaults)", () => {
    const result = parseConfig(baselineConfig({ branchPrefix: "feature" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.branchPrefix).toBe("feature");
    expect(result.value.output.commitType).toBe("chore");
  });

  it("round-trips commit_type independently (branch_prefix still defaults)", () => {
    const result = parseConfig(baselineConfig({ commitType: "feat" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.commitType).toBe("feat");
    expect(result.value.output.branchPrefix).toBe("ghostrail");
  });

  it("parses the output booleans alongside branch_prefix / commit_type", () => {
    const result = parseConfig(baselineConfig({ branchPrefix: "bot", commitType: "fix" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.openPr).toBe(true);
    expect(result.value.output.draft).toBe(false);
    expect(result.value.output.autoMerge).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * Oracle: specs/release-pass.spec.md, "Config: an optional `[release]`
 * section". Modeled on test/config/triage-config.test.ts.
 */
const BASELINE = `
[factory]
name = "releasetest"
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

/** Return the baseline config, optionally with a `[release]` block appended. */
function withRelease(block?: string): string {
  return block ? `${BASELINE}\n${block}\n` : BASELINE;
}

describe("optional [release] config table", () => {
  it("is undefined when the [release] table is absent, and the rest parses ok", () => {
    const result = parseConfig(withRelease());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.release).toBeUndefined();
    expect(result.value.factory.name).toBe("releasetest");
  });

  it("is populated with the prompt when present", () => {
    const result = parseConfig(withRelease(`[release]\nprompt = "prompts/release.md"`));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.release).toEqual({ prompt: "prompts/release.md" });
  });

  it("fails with an error at `release.prompt` when prompt is missing", () => {
    const result = parseConfig(withRelease("[release]"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "release.prompt")).toBe(true);
  });

  it("fails with an error at `release` when it is not a table", () => {
    // A root-level scalar has to precede the first `[table]` header in TOML.
    const result = parseConfig(`release = "on"\n${BASELINE}`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "release" && e.message === "must be a table")).toBe(
      true,
    );
  });
});

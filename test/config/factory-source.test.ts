import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * A minimal, known-good ghostrail config. `[factory]` carries `name` and
 * `base_branch` but no `source`. Callers append a `source = ...` line (or not)
 * to exercise the optional clone-source field in isolation.
 */
function baselineConfig(factorySourceLine = ""): string {
  return `
[factory]
name = "ghostrail"
base_branch = "main"
${factorySourceLine}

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
max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"

[output]
open_pr = true
auto_merge = false
`;
}

describe("[factory].source clone-source field", () => {
  it("is undefined (key absent) when the [factory] table omits source", () => {
    const result = parseConfig(baselineConfig());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.factory.source).toBeUndefined();
    expect("source" in result.value.factory).toBe(false);
  });

  it("still parses factory.name and factory.baseBranch when source is absent", () => {
    const result = parseConfig(baselineConfig());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.factory.name).toBe("ghostrail");
    expect(result.value.factory.baseBranch).toBe("main");
  });

  it.each([["https://github.com/o/r.git"], ["../sibling-repo"], ["git@github.com:o/r.git"]])(
    "round-trips the string source %j unchanged",
    (source) => {
      const result = parseConfig(baselineConfig(`source = "${source}"`));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.factory.source).toBe(source);
    },
  );

  it("keeps factory.name and factory.baseBranch parsing normally alongside source", () => {
    const result = parseConfig(baselineConfig(`source = "../sibling-repo"`));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.factory.name).toBe("ghostrail");
    expect(result.value.factory.baseBranch).toBe("main");
    expect(result.value.factory.source).toBe("../sibling-repo");
  });

  it("fails with a factory.source error when source is a TOML integer", () => {
    const result = parseConfig(baselineConfig("source = 5"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "factory.source")).toBe(true);
  });

  it("fails with a factory.source error when source is a TOML array", () => {
    const result = parseConfig(baselineConfig(`source = ["a", "b"]`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "factory.source")).toBe(true);
  });

  it("rejects factory.source values starting with '-'", () => {
    const result = parseConfig(baselineConfig('source = "--upload-pack=evil"'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({
      path: "factory.source",
      message: 'must not start with "-"',
    });
  });

  it("rejects factory.base_branch values starting with '-'", () => {
    const configWithDashBranch = baselineConfig().replace(
      'base_branch = "main"',
      'base_branch = "--exec=evil"',
    );
    const result = parseConfig(configWithDashBranch);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({
      path: "factory.base_branch",
      message: 'must not start with "-"',
    });
  });
});

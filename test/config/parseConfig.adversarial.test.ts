import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/load.js";

/**
 * Adversarial tests for `parseConfig`, authored ONLY from the spec + type
 * façade. The oracle comes from the documented contract, never from the
 * implementation body.
 *
 * Contract recap:
 *   parseConfig(toml: string): Result<GhostrailConfig>
 *   Result<T> = { ok: true; value: T } | { ok: false; errors: ConfigError[] }
 *   ConfigError = { path: string; message: string }
 */

// A complete minimal valid config: factory.name + source.kind + agent.kind +
// agent.prompt. Everything else must be filled by defaults.
const MINIMAL = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "prompts/main.md"
`;

describe("parseConfig — minimal valid config + defaults", () => {
  it("parses a minimal valid config as ok:true", () => {
    const result = parseConfig(MINIMAL);
    expect(result.ok).toBe(true);
  });

  it("fills in EVERY default on success", () => {
    const result = parseConfig(MINIMAL);
    expect(result.ok).toBe(true);
    if (!result.ok) return; // narrow for TS; assertion above is the real gate

    const cfg = result.value;

    // Echoed required fields.
    expect(cfg.factory.name).toBe("acme");
    expect(cfg.source.kind).toBe("linear");
    expect(cfg.agent.kind).toBe("claude-code");
    expect(cfg.agent.prompt).toBe("prompts/main.md");

    // factory.baseBranch -> "main"
    expect(cfg.factory.baseBranch).toBe("main");

    // source.team echoed; eligible -> { labels: [] } with no assignee filter by default
    expect(cfg.source.team).toBe("TJ");
    expect(cfg.source.eligible.labels).toEqual([]);
    expect(cfg.source.eligible.assignee).toBeUndefined();

    // agent.allowedTools -> the 6-tool list, exactly and in order.
    expect(cfg.agent.allowedTools).toEqual(["Read", "Edit", "Write", "Bash", "Grep", "Glob"]);

    // backend -> { kind: "local-worktree" }
    expect(cfg.backend.kind).toBe("local-worktree");

    // gate.commands -> []
    expect(cfg.gate.commands).toEqual([]);

    // guardrails defaults.
    expect(cfg.guardrails.maxItemsPerRun).toBe(3);
    expect(cfg.guardrails.budgetUsdPerItem).toBe(3);
    expect(cfg.guardrails.timeoutMs).toBe(1_800_000);
    expect(cfg.guardrails.maxCostUsdPerRun).toBe(5);
    expect(cfg.guardrails.claimTtlMs).toBe(7_200_000);

    // output -> { openPr: true, autoMerge: false }
    expect(cfg.output.openPr).toBe(true);
    expect(cfg.output.autoMerge).toBe(false);
  });

  it("reports no errors on a successful parse (no `value`-only invariant leak)", () => {
    const result = parseConfig(MINIMAL);
    expect(result.ok).toBe(true);
    // On ok:true there is a value; the errors channel does not exist.
    if (result.ok) {
      expect(result.value).toBeDefined();
    }
  });
});

describe("parseConfig — snake_case normalization to camelCase", () => {
  it("normalizes base_branch, allowed_tools, max_items_per_run, open_pr, auto_merge, claim_ttl", () => {
    const toml = `
[factory]
name = "acme"
base_branch = "develop"

[source]
kind = "github-issues"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"
allowed_tools = ["Read", "Bash"]

[guardrails]
max_items_per_run = 7
claim_ttl = "1h"

[output]
open_pr = false
auto_merge = true
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const cfg = result.value;
    expect(cfg.factory.baseBranch).toBe("develop");
    expect(cfg.agent.allowedTools).toEqual(["Read", "Bash"]);
    expect(cfg.guardrails.maxItemsPerRun).toBe(7);
    expect(cfg.guardrails.claimTtlMs).toBe(3_600_000); // "1h"
    expect(cfg.output.openPr).toBe(false);
    expect(cfg.output.autoMerge).toBe(true);
  });
});

describe("parseConfig — eligible.label as string vs array", () => {
  it("accepts a single string label and wraps it in a one-element labels array", () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[source.eligible]
label = "ready"

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.labels).toEqual(["ready"]);
  });

  it("accepts an array of labels as-is", () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[source.eligible]
label = ["ready", "triaged", "p1"]

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.labels).toEqual(["ready", "triaged", "p1"]);
  });
});

describe("parseConfig — duration parsing to milliseconds", () => {
  it('parses guardrails.timeout "45m" to 2_700_000 ms', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"

[guardrails]
timeout = "45m"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.timeoutMs).toBe(2_700_000);
  });

  it('parses claim_ttl "1h" to 3_600_000 ms', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"

[guardrails]
claim_ttl = "1h"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.guardrails.claimTtlMs).toBe(3_600_000);
  });
});

describe("parseConfig — error reporting with exact paths", () => {
  it('invalid TOML syntax -> single error at path "" whose message begins with "invalid TOML"', () => {
    // Unterminated string / dangling assignment is not valid TOML.
    const result = parseConfig("this is = = not valid toml [[[");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBe(1);
    const first = result.errors[0];
    expect(first).toBeDefined();
    if (!first) return;
    expect(first.path).toBe("");
    expect(first.message.startsWith("invalid TOML")).toBe(true);
  });

  it('missing [factory] table -> error at path "factory"', () => {
    const toml = `
[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "factory")).toBe(true);
  });

  it('[factory] without name -> error at path "factory.name"', () => {
    const toml = `
[factory]
base_branch = "main"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "factory.name")).toBe(true);
  });

  it('source.kind = "jira" (bad enum) -> error at path "source.kind"', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "jira"

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.kind")).toBe(true);
  });

  it('backend.kind = "vm" (bad enum) -> error at path "backend.kind"', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"

[backend]
kind = "vm"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "backend.kind")).toBe(true);
  });

  it('guardrails.timeout = "soon" (invalid duration) -> error at path "guardrails.timeout"', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"

[guardrails]
timeout = "soon"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.timeout")).toBe(true);
  });

  it('guardrails.max_items_per_run = 0 (non-positive) -> error at path "guardrails.max_items_per_run"', () => {
    const toml = `
[factory]
name = "acme"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "p.md"

[guardrails]
max_items_per_run = 0
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "guardrails.max_items_per_run")).toBe(true);
  });
});

describe("parseConfig — all problems reported, not just the first", () => {
  it("missing factory.name AND invalid source.kind -> at least two errors", () => {
    const toml = `
[factory]
base_branch = "main"

[source]
kind = "jira"

[agent]
kind = "claude-code"
prompt = "p.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
    expect(result.errors.some((e) => e.path === "factory.name")).toBe(true);
    expect(result.errors.some((e) => e.path === "source.kind")).toBe(true);
  });

  it("failure results carry a non-empty errors array", () => {
    const result = parseConfig(`[source]\nkind = "linear"\n`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Array.isArray(result.errors)).toBe(true);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe("parseConfig — never throws, always returns a result", () => {
  const garbage: string[] = [
    "",
    "   ",
    "\n\n",
    "not toml at all",
    "[[[[",
    "= = =",
    "key = ",
    '"unterminated',
    "🙈🙉🙊",
    "[factory]\nname = 123", // wrong type for name
    " ",
    '[factory]\nname = "a"\n[source]\nkind = "linear"\n[agent]\nkind=""\nprompt=""',
  ];

  for (const input of garbage) {
    it(`returns a result object (never throws) for input: ${JSON.stringify(input).slice(0, 40)}`, () => {
      let result: ReturnType<typeof parseConfig> | undefined;
      expect(() => {
        result = parseConfig(input);
      }).not.toThrow();
      expect(result).toBeDefined();
      if (!result) return;
      expect(typeof result.ok).toBe("boolean");
      // Exactly one channel is populated per the discriminated union.
      if (result.ok) {
        expect(result.value).toBeDefined();
      } else {
        expect(Array.isArray(result.errors)).toBe(true);
        expect(result.errors.length).toBeGreaterThan(0);
      }
    });
  }
});

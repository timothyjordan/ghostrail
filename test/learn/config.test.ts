import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/load.js";
import {
  DEFAULT_LEARN_BRANCH_PREFIX,
  DEFAULT_LEARN_EVERY_MS,
  DEFAULT_LEARN_LOOKBACK_DAYS,
  DEFAULT_LEARN_MAX_ITEMS,
} from "../../src/config/schema.js";

const BASE_TOML = `
[factory]
name = "research"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo" }

[agent]
kind = "claude-code"
prompt = "prompts/research.md"
`;

describe("[learn] config parsing and validation", () => {
  it("leaves config.learn undefined when [learn] is absent", () => {
    const res = parseConfig(BASE_TOML);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.learn).toBeUndefined();
  });

  it("populates defaults for minimal valid [learn] config", () => {
    const res = parseConfig(`
${BASE_TOML}
[learn]
prompt = "prompts/learn.md"
targets = ["reference/research-rules.md", "project-instructions.md"]
`);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.learn).toEqual({
      prompt: "prompts/learn.md",
      targets: ["reference/research-rules.md", "project-instructions.md"],
      lookbackDays: DEFAULT_LEARN_LOOKBACK_DAYS,
      everyMs: DEFAULT_LEARN_EVERY_MS,
      branchPrefix: DEFAULT_LEARN_BRANCH_PREFIX,
      maxItemsPerRun: DEFAULT_LEARN_MAX_ITEMS,
      runGate: true,
    });
  });

  it("parses all optional [learn] fields and honors every = 'off'", () => {
    const res = parseConfig(`
${BASE_TOML}
[learn]
prompt = "prompts/learn.md"
targets = ["reference/**"]
include_paths = ["**/*.md"]
exclude_paths = ["README.md", "scripts/**"]
lookback_days = 30
every = "off"
branch_prefix = "improve"
max_items_per_run = 3
run_gate = false
`);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.learn).toEqual({
      prompt: "prompts/learn.md",
      targets: ["reference/**"],
      includePaths: ["**/*.md"],
      excludePaths: ["README.md", "scripts/**"],
      lookbackDays: 30,
      branchPrefix: "improve",
      maxItemsPerRun: 3,
      runGate: false,
    });
    expect(res.value.learn?.everyMs).toBeUndefined();
  });

  it("rejects non-table [learn]", () => {
    const res = parseConfig(`learn = true\n${BASE_TOML}`);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.some((e) => e.path === "learn")).toBe(true);
  });

  it("rejects missing or unsafe prompt and missing or empty targets", () => {
    const missing = parseConfig(`${BASE_TOML}\n[learn]\n`);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors.some((e) => e.path === "learn.prompt")).toBe(true);
      expect(missing.errors.some((e) => e.path === "learn.targets")).toBe(true);
    }

    const unsafe = parseConfig(`
${BASE_TOML}
[learn]
prompt = "../escape.md"
targets = []
`);
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) {
      expect(unsafe.errors.some((e) => e.path === "learn.prompt")).toBe(true);
      expect(unsafe.errors.some((e) => e.path === "learn.targets")).toBe(true);
    }
  });

  it("rejects invalid path patterns, non-positive integers, and unsafe branch prefixes", () => {
    const res = parseConfig(`
${BASE_TOML}
[learn]
prompt = "prompts/learn.md"
targets = ["../outside.md"]
include_paths = ["../bad/**"]
exclude_paths = ["foo/../bar"]
lookback_days = 0
max_items_per_run = -2
branch_prefix = "../bad"
`);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.some((e) => e.path === "learn.targets[0]")).toBe(true);
    expect(res.errors.some((e) => e.path === "learn.include_paths[0]")).toBe(true);
    expect(res.errors.some((e) => e.path === "learn.exclude_paths[0]")).toBe(true);
    expect(res.errors.some((e) => e.path === "learn.lookback_days")).toBe(true);
    expect(res.errors.some((e) => e.path === "learn.max_items_per_run")).toBe(true);
    expect(res.errors.some((e) => e.path === "learn.branch_prefix")).toBe(true);
  });

  it("rejects leading dash or whitespace in branch_prefix", () => {
    for (const bad of ["-flag", "/leading", "has space", "a..b", "trail/"]) {
      const res = parseConfig(`
${BASE_TOML}
[learn]
prompt = "prompts/learn.md"
targets = ["prompts/**"]
branch_prefix = ${JSON.stringify(bad)}
`);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.some((e) => e.path === "learn.branch_prefix")).toBe(true);
      }
    }
  });
});

import { describe, expect, it } from "vitest";
import {
  DEFAULT_RESPOND_EVERY_MS,
  DEFAULT_TRIAGE_EVERY_MS,
  parseConfig,
} from "../../src/config/index.js";

/**
 * Oracle: specs/watch-all-passes.spec.md (TJ-1664), "When a pass is due".
 */
const BASELINE = `
[factory]
name = "every-spec"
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
max_items_per_run = 3

[output]
open_pr = true
auto_merge = false
`;

const withRespond = (body: string): string =>
  `${BASELINE}\n[respond]\nprompt = "prompts/respond.md"\n${body}\n`;
const withTriage = (body: string): string =>
  `${BASELINE}\n[triage]\nprompt = "prompts/triage.md"\n${body}\n`;

describe("[respond].every", () => {
  it("defaults to 5m, the interval of a pass a human is waiting on", () => {
    const result = parseConfig(withRespond(""));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.everyMs).toBe(DEFAULT_RESPOND_EVERY_MS);
    expect(DEFAULT_RESPOND_EVERY_MS).toBe(5 * 60_000);
  });

  it("parses a duration string", () => {
    const result = parseConfig(withRespond('every = "90s"'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.everyMs).toBe(90_000);
  });

  it('leaves the pass unscheduled on "off", without disabling the command', () => {
    const result = parseConfig(withRespond('every = "off"'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.everyMs).toBeUndefined();
    expect(result.value.respond?.prompt).toBe("prompts/respond.md");
  });

  it("reports a non-duration string as a config error at respond.every", () => {
    const result = parseConfig(withRespond('every = "sometimes"'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.path === "respond.every")).toBe(true);
  });

  it("reports a non-string value rather than coercing it", () => {
    const result = parseConfig(withRespond("every = 300"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.path === "respond.every")).toBe(true);
  });
});

describe("[triage].every", () => {
  it("defaults to 30m: decomposing an issue is never urgent and costs an agent run", () => {
    const result = parseConfig(withTriage(""));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triage?.everyMs).toBe(DEFAULT_TRIAGE_EVERY_MS);
    expect(DEFAULT_TRIAGE_EVERY_MS).toBe(30 * 60_000);
  });

  it('accepts "off" and a duration alike', () => {
    const off = parseConfig(withTriage('every = "off"'));
    expect(off.ok).toBe(true);
    if (off.ok) expect(off.value.triage?.everyMs).toBeUndefined();

    const hourly = parseConfig(withTriage('every = "1h"'));
    expect(hourly.ok).toBe(true);
    if (hourly.ok) expect(hourly.value.triage?.everyMs).toBe(3_600_000);
  });

  it("keeps eligible working alongside every", () => {
    const result = parseConfig(
      withTriage('every = "1h"\neligible = { state = "Todo", label = "triage" }'),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triage?.everyMs).toBe(3_600_000);
    expect(result.value.triage?.eligible.state).toBe("Todo");
  });
});

describe("a config with neither section", () => {
  it("schedules nothing extra and still parses", () => {
    const result = parseConfig(BASELINE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond).toBeUndefined();
    expect(result.value.triage).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_RESPOND_EVERY_MS, parseConfig } from "../../src/config/index.js";

/**
 * A valid baseline config with NO `[respond]` block. Mirrors the shape of
 * `ghostrail.toml` / `templates/<name>/ghostrail.toml`: `[source]` uses `team = "..."`.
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
    expect(result.value.respond).toEqual({
      prompt: "prompts/respond.md",
      ignoreAuthors: [],
      everyMs: DEFAULT_RESPOND_EVERY_MS,
    });
    expect(result.value.respond?.prompt).toBe("prompts/respond.md");
  });

  it("errors at respond.prompt when [respond] is present but prompt is missing", () => {
    const result = parseConfig(withRespond(null));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "respond.prompt")).toBe(true);
  });
});

/**
 * Oracle: specs/respond-comment-filtering.spec.md (TJ-1667), "Config surface".
 */
describe("[respond].ignore_authors", () => {
  const withIgnoreAuthors = (literal: string): string =>
    `${BASELINE}\n[respond]\nprompt = "prompts/respond.md"\nignore_authors = ${literal}\n`;

  it("defaults to an empty list when the key is absent", () => {
    const result = parseConfig(withRespond("prompts/respond.md"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.ignoreAuthors).toEqual([]);
  });

  it("parses a list of logins", () => {
    const result = parseConfig(withIgnoreAuthors('["linear", "dependabot"]'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.ignoreAuthors).toEqual(["linear", "dependabot"]);
  });

  it("reports a non-array value as a config error at respond.ignore_authors", () => {
    const result = parseConfig(withIgnoreAuthors('"linear"'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.path === "respond.ignore_authors")).toBe(true);
  });

  it("reports an array holding a non-string rather than silently ignoring it", () => {
    const result = parseConfig(withIgnoreAuthors('["linear", 7]'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.path === "respond.ignore_authors")).toBe(true);
  });

  it("does not make prompt any less required", () => {
    const result = parseConfig(`${BASELINE}\n[respond]\nignore_authors = ["linear"]\n`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.path === "respond.prompt")).toBe(true);
  });
});

describe("[respond].allowed_authors and [respond].allowed_associations", () => {
  it("omits both fields when absent", () => {
    const result = parseConfig(withRespond("prompts/respond.md"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.allowedAuthors).toBeUndefined();
    expect(result.value.respond?.allowedAssociations).toBeUndefined();
  });

  it("parses allowed_authors and allowed_associations string arrays", () => {
    const toml = `${BASELINE}\n[respond]\nprompt = "prompts/respond.md"\nallowed_authors = ["contractor-1", "reviewer-2"]\nallowed_associations = ["OWNER", "CONTRIBUTOR"]\n`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.respond?.allowedAuthors).toEqual(["contractor-1", "reviewer-2"]);
    expect(result.value.respond?.allowedAssociations).toEqual(["OWNER", "CONTRIBUTOR"]);
  });

  it("rejects non-array or invalid entries for allowed_authors and allowed_associations", () => {
    const badAuthors = parseConfig(
      `${BASELINE}\n[respond]\nprompt = "prompts/respond.md"\nallowed_authors = "contractor-1"\n`,
    );
    expect(badAuthors.ok).toBe(false);
    if (!badAuthors.ok) {
      expect(badAuthors.errors.some((error) => error.path === "respond.allowed_authors")).toBe(
        true,
      );
    }

    const badAssocs = parseConfig(
      `${BASELINE}\n[respond]\nprompt = "prompts/respond.md"\nallowed_associations = ["OWNER", ""]\n`,
    );
    expect(badAssocs.ok).toBe(false);
    if (!badAssocs.ok) {
      expect(badAssocs.errors.some((error) => error.path === "respond.allowed_associations")).toBe(
        true,
      );
    }
  });
});

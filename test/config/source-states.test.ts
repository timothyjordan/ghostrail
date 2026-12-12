import { describe, expect, it } from "vitest";
import {
  formatEffectiveConfig,
  parseConfig,
  resolveEffectiveConfig,
} from "../../src/config/index.js";

function buildToml(extraSourceLines: readonly string[] = []): string {
  return [
    "[factory]",
    'name = "test-factory"',
    'base_branch = "main"',
    "",
    "[source]",
    'kind = "linear"',
    'team = "TJ"',
    ...extraSourceLines,
    'eligible = { state = "Todo", label = "factory" }',
    "",
    "[agent]",
    'kind = "claude-code"',
    'prompt = "prompts/fix.md"',
    "",
    "[backend]",
    'kind = "local-worktree"',
    "",
    "[output]",
    "open_pr = true",
    "auto_merge = false",
  ].join("\n");
}

describe("[source] in_progress_state and reset_state", () => {
  it("leaves inProgressState and resetState undefined when omitted", () => {
    const result = parseConfig(buildToml());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.inProgressState).toBeUndefined();
    expect(result.value.source.resetState).toBeUndefined();
  });

  it("parses in_progress_state and reset_state into camelCase fields", () => {
    const result = parseConfig(
      buildToml(['in_progress_state = "Working"', 'reset_state = "Needs Attention"']),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.inProgressState).toBe("Working");
    expect(result.value.source.resetState).toBe("Needs Attention");
  });

  it("rejects empty strings for in_progress_state and reset_state", () => {
    const result = parseConfig(buildToml(['in_progress_state = ""', 'reset_state = ""']));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.in_progress_state")).toBe(true);
    expect(result.errors.some((e) => e.path === "source.reset_state")).toBe(true);
  });

  it("rejects non-string values for in_progress_state and reset_state", () => {
    const result = parseConfig(buildToml(["in_progress_state = 42", "reset_state = true"]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.in_progress_state")).toBe(true);
    expect(result.errors.some((e) => e.path === "source.reset_state")).toBe(true);
  });

  it("emits source.in_progress_state and source.reset_state in formatEffectiveConfig when set", () => {
    const resolved = resolveEffectiveConfig({
      repoToml: buildToml(['in_progress_state = "Working"', 'reset_state = "Needs Attention"']),
      repoPath: "/repo/ghostrail.toml",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const formatted = formatEffectiveConfig(resolved.value);
    expect(formatted).toContain('source.in_progress_state = "Working"  # repo');
    expect(formatted).toContain('source.reset_state = "Needs Attention"  # repo');
  });

  it("omits source.in_progress_state and source.reset_state from formatEffectiveConfig when unset", () => {
    const resolved = resolveEffectiveConfig({
      repoToml: buildToml(),
      repoPath: "/repo/ghostrail.toml",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const formatted = formatEffectiveConfig(resolved.value);
    expect(formatted).not.toContain("source.in_progress_state");
    expect(formatted).not.toContain("source.reset_state");
  });
});

describe("[source] in_progress_label and human_assignee", () => {
  it("leaves inProgressLabel and humanAssignee undefined when omitted", () => {
    const result = parseConfig(buildToml());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.inProgressLabel).toBeUndefined();
    expect(result.value.source.humanAssignee).toBeUndefined();
  });

  it("parses in_progress_label and human_assignee into camelCase fields", () => {
    const result = parseConfig(
      buildToml(['in_progress_label = "in-progress"', 'human_assignee = "octocat"']),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.inProgressLabel).toBe("in-progress");
    expect(result.value.source.humanAssignee).toBe("octocat");
  });

  it("rejects empty strings and non-strings for in_progress_label and human_assignee", () => {
    const empty = parseConfig(buildToml(['in_progress_label = ""', 'human_assignee = ""']));
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors.some((e) => e.path === "source.in_progress_label")).toBe(true);
      expect(empty.errors.some((e) => e.path === "source.human_assignee")).toBe(true);
    }

    const wrongTypes = parseConfig(buildToml(["in_progress_label = 123", "human_assignee = true"]));
    expect(wrongTypes.ok).toBe(false);
    if (!wrongTypes.ok) {
      expect(wrongTypes.errors.some((e) => e.path === "source.in_progress_label")).toBe(true);
      expect(wrongTypes.errors.some((e) => e.path === "source.human_assignee")).toBe(true);
    }
  });

  it("emits source.in_progress_label and source.human_assignee in formatEffectiveConfig when set", () => {
    const resolved = resolveEffectiveConfig({
      repoToml: buildToml(['in_progress_label = "in-progress"', 'human_assignee = "octocat"']),
      repoPath: "/repo/ghostrail.toml",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const formatted = formatEffectiveConfig(resolved.value);
    expect(formatted).toContain('source.in_progress_label = "in-progress"  # repo');
    expect(formatted).toContain('source.human_assignee = "octocat"  # repo');
  });

  it("omits source.in_progress_label and source.human_assignee from formatEffectiveConfig when unset", () => {
    const resolved = resolveEffectiveConfig({
      repoToml: buildToml(),
      repoPath: "/repo/ghostrail.toml",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const formatted = formatEffectiveConfig(resolved.value);
    expect(formatted).not.toContain("source.in_progress_label");
    expect(formatted).not.toContain("source.human_assignee");
  });
});


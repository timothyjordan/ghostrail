import { describe, expect, it } from "vitest";
import { DEFAULT_REVIEW_GATE, parseConfig } from "../../src/config/index.js";

const BASELINE = `
[factory]
name = "reviewtest"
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
open_pr = true
auto_merge = false
`;

function withReview(block?: string): string {
  return block ? `${BASELINE}\n${block}\n` : BASELINE;
}

describe("optional [review] config table", () => {
  it("is undefined when absent so existing repos keep their prior behavior", () => {
    const result = parseConfig(withReview());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.review).toBeUndefined();
  });

  it("fills all defaults when an empty [review] table is present", () => {
    const result = parseConfig(withReview("[review]"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.review).toEqual(DEFAULT_REVIEW_GATE);
  });

  it("parses all explicit [review] fields", () => {
    const result = parseConfig(
      withReview(`
[review]
wait_for_ci = false
reviewers = ["roborev", "coderabbitai[bot]"]
max_fix_attempts = 5
open_as_draft_until_green = false
notify_assignee = "octocat"
settle_window = "2m"
`),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.review).toEqual({
      waitForCi: false,
      reviewers: ["roborev", "coderabbitai[bot]"],
      maxFixAttempts: 5,
      openAsDraftUntilGreen: false,
      notifyAssignee: "octocat",
      settleWindowMs: 120_000,
    });
  });

  it("rejects non-table [review]", () => {
    const result = parseConfig(`review = true\n${BASELINE}`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "review" && e.message === "must be a table")).toBe(
      true,
    );
  });

  it("rejects non-positive or non-integer max_fix_attempts", () => {
    for (const bad of ["0", "-2", "1.5", '"three"']) {
      const result = parseConfig(withReview(`[review]\nmax_fix_attempts = ${bad}`));
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.errors.some((e) => e.path === "review.max_fix_attempts")).toBe(true);
    }
  });

  it("rejects invalid reviewers arrays and invalid settle_window durations", () => {
    const badReviewers = parseConfig(withReview(`[review]\nreviewers = ["roborev", ""]`));
    expect(badReviewers.ok).toBe(false);
    if (!badReviewers.ok) {
      expect(badReviewers.errors.some((e) => e.path === "review.reviewers")).toBe(true);
    }

    const badWindow = parseConfig(withReview(`[review]\nsettle_window = "soon"`));
    expect(badWindow.ok).toBe(false);
    if (!badWindow.ok) {
      expect(badWindow.errors.some((e) => e.path === "review.settle_window")).toBe(true);
    }
  });
});

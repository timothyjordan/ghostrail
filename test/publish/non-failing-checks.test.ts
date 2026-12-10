import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import type { ReviewGateConfig } from "../../src/config/schema.js";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/page.js";
import { REVIEW_PAGE_HTML } from "../../src/dashboard/review-page.js";
import {
  type CheckRun,
  NON_FAILING_CONCLUSIONS,
  type PrStatus,
  hasFailingCheck,
} from "../../src/publish/githost.js";
import { evaluateGreenGate } from "../../src/respond/green-gate.js";
import { renderCiFailureFeedback } from "../../src/respond/respond.js";

describe("NON_FAILING_CONCLUSIONS (AUD-019)", () => {
  it("includes success, skipped, and neutral", () => {
    expect(NON_FAILING_CONCLUSIONS.has("success")).toBe(true);
    expect(NON_FAILING_CONCLUSIONS.has("skipped")).toBe(true);
    expect(NON_FAILING_CONCLUSIONS.has("neutral")).toBe(true);
    expect(NON_FAILING_CONCLUSIONS.has("failure")).toBe(false);
    expect(NON_FAILING_CONCLUSIONS.has("timed_out")).toBe(false);
    expect(NON_FAILING_CONCLUSIONS.has("cancelled")).toBe(false);
  });

  it("treats skipped and neutral checks as non-failing in hasFailingCheck", () => {
    const checks: CheckRun[] = [
      { name: "lint", status: "completed", conclusion: "success" },
      { name: "deploy-preview", status: "completed", conclusion: "skipped" },
      { name: "advisory", status: "completed", conclusion: "neutral" },
    ];
    expect(hasFailingCheck(checks)).toBe(false);
    expect(
      hasFailingCheck([...checks, { name: "unit", status: "completed", conclusion: "failure" }]),
    ).toBe(true);
  });

  it("omits skipped and neutral checks from renderCiFailureFeedback", () => {
    const status: PrStatus = {
      state: "open",
      url: "https://github.com/org/repo/pull/1",
      checks: [
        { name: "lint", status: "completed", conclusion: "success" },
        { name: "deploy", status: "completed", conclusion: "skipped" },
        { name: "info", status: "completed", conclusion: "neutral" },
        { name: "unit", status: "completed", conclusion: "failure" },
      ],
    };
    const md = renderCiFailureFeedback(status);
    expect(md).toContain("- unit: failure");
    expect(md).not.toContain("deploy");
    expect(md).not.toContain("info");
    expect(md).not.toContain("lint");
  });

  it("treats skipped and neutral checks as green in evaluateGreenGate", () => {
    const config: ReviewGateConfig = {
      waitForCi: true,
      reviewers: [],
      maxFixAttempts: 3,
      openAsDraftUntilGreen: true,
      settleWindowMs: 60_000,
    };
    const decision = evaluateGreenGate({
      config,
      status: {
        state: "open",
        url: "https://github.com/org/repo/pull/1",
        checks: [
          { name: "build", status: "completed", conclusion: "success" },
          { name: "optional", status: "completed", conclusion: "skipped" },
          { name: "notice", status: "completed", conclusion: "neutral" },
        ],
      },
      reviewerFindings: [],
      lastPushAt: "2026-02-01T00:00:00Z",
      now: "2026-02-01T00:05:00Z",
      fixAttempts: 0,
      alreadyNotifiedGreen: false,
    });
    expect(decision).toEqual({ state: "green" });
  });

  it("board, dashboard, and review pages treat skipped and neutral checks as non-failing", () => {
    const boardHtml = PAGE_HTML;
    const dashboardHtml = DASHBOARD_PAGE_HTML;
    const reviewHtml = REVIEW_PAGE_HTML;

    for (const html of [boardHtml, dashboardHtml, reviewHtml]) {
      expect(html).toContain('NON_FAILING_CONCLUSIONS = new Set(["success","skipped","neutral"])');
      expect(html).not.toContain('c.conclusion !== "success"');
    }

    // Evaluate the inline ciFailed and checkLineHtml functions from board and dashboard pages.
    for (const html of [boardHtml, dashboardHtml]) {
      const ciFailedMatch =
        /const NON_FAILING_CONCLUSIONS = [\s\S]*?function ciFailed\(status\) \{[\s\S]*?\n\}/.exec(
          html,
        );
      expect(ciFailedMatch).not.toBeNull();
      const runCiFailed = new Function(
        "status",
        `${ciFailedMatch?.[0] ?? ""}\nreturn ciFailed(status);`,
      ) as (status: unknown) => boolean;

      expect(
        runCiFailed({
          available: true,
          state: "open",
          checks: [
            { name: "lint", conclusion: "success" },
            { name: "optional", conclusion: "skipped" },
            { name: "notice", conclusion: "neutral" },
          ],
        }),
      ).toBe(false);
      expect(
        runCiFailed({
          available: true,
          state: "open",
          checks: [
            { name: "optional", conclusion: "skipped" },
            { name: "unit", conclusion: "failure" },
          ],
        }),
      ).toBe(true);
    }
  });
});

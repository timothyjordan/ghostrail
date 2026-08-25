import { describe, expect, it } from "vitest";
import { findRunIdForPr } from "../../src/respond/run-row.js";
import { type RunRow, emptyRow } from "../../src/store/events.js";

/**
 * Oracle: specs/respond-continues-its-run-row.spec.md (TJ-1665), "Finding the
 * row to continue".
 */
function row(runId: string, over: Partial<RunRow> = {}): RunRow {
  return { ...emptyRow(runId), ...over };
}

describe("findRunIdForPr", () => {
  it("finds the row that opened the pull request", () => {
    const rows = [row("other", { prNumber: 3 }), row("wanted", { prNumber: 7 })];
    expect(findRunIdForPr(rows, 7)).toBe("wanted");
  });

  it("is undefined when no row covers the PR", () => {
    expect(findRunIdForPr([row("a", { prNumber: 3 })], 7)).toBeUndefined();
  });

  it("is undefined for an empty store, so the pass starts a row of its own", () => {
    expect(findRunIdForPr([], 7)).toBeUndefined();
  });

  it("never matches a row that has no PR number", () => {
    const rows = [row("triage-run", { itemId: "TJ-1", kind: "triage" })];
    expect(findRunIdForPr(rows, 7)).toBeUndefined();
  });

  it("prefers the most recently active row when several match", () => {
    const rows = [
      row("old", { prNumber: 7, startedAt: 100, finishedAt: 200 }),
      row("newest", { prNumber: 7, startedAt: 900, finishedAt: 1000 }),
      row("middle", { prNumber: 7, startedAt: 400, finishedAt: 500 }),
    ];
    expect(findRunIdForPr(rows, 7)).toBe("newest");
  });

  it("falls back to startedAt for a row that has not finished", () => {
    const rows = [
      row("finished", { prNumber: 7, startedAt: 100, finishedAt: 200 }),
      row("running", { prNumber: 7, startedAt: 500 }),
    ];
    expect(findRunIdForPr(rows, 7)).toBe("running");
  });

  it("is deterministic when matches carry no timestamps at all", () => {
    const rows = [row("first", { prNumber: 7 }), row("second", { prNumber: 7 })];
    expect(findRunIdForPr(rows, 7)).toBe("second");
    expect(findRunIdForPr(rows, 7)).toBe("second");
  });

  it("does not match a different PR whose number merely looks similar", () => {
    const rows = [row("seventy", { prNumber: 70 })];
    expect(findRunIdForPr(rows, 7)).toBeUndefined();
  });
});

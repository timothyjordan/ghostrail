import { describe, expect, it } from "vitest";
import { computeStats, parseRoute } from "../../src/board/index.js";
import type { RunRow } from "../../src/store/index.js";

function row(partial: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: "r",
    gate: [],
    artifacts: [],
    events: 0,
    ...partial,
  };
}

describe("computeStats", () => {
  it("returns zeroed stats for empty input", () => {
    expect(computeStats([])).toEqual({
      total: 0,
      byState: {},
      prCount: 0,
      successRate: 0,
      medianDurationMs: null,
      gateFailures: [],
    });
  });

  it("counts total as the number of rows", () => {
    const rows = [row(), row(), row()];
    expect(computeStats(rows).total).toBe(3);
  });

  it("counts rows per state, bucketing undefined state under 'in-progress'", () => {
    const rows = [
      row({ state: "done" }),
      row({ state: "done" }),
      row({ state: "failed" }),
      row({}),
    ];
    expect(computeStats(rows).byState).toEqual({
      done: 2,
      failed: 1,
      "in-progress": 1,
    });
  });

  it("computes successRate as done over rows with a defined state", () => {
    const rows = [
      row({ state: "done" }),
      row({ state: "done" }),
      row({ state: "failed" }),
      row({}),
    ];
    expect(computeStats(rows).successRate).toBe(2 / 3);
  });

  it("returns successRate 0 when no rows have a state", () => {
    const rows = [row({}), row({})];
    expect(computeStats(rows).successRate).toBe(0);
  });

  it("counts prCount only for rows with a defined prNumber", () => {
    const rows = [row({ prNumber: 1 }), row({ prNumber: 2 }), row({})];
    expect(computeStats(rows).prCount).toBe(2);
  });

  it("computes median for an even count as the average of the two middle values", () => {
    const rows = [row({ startedAt: 0, finishedAt: 100 }), row({ startedAt: 0, finishedAt: 300 })];
    expect(computeStats(rows).medianDurationMs).toBe(200);
  });

  it("computes median for an odd count as the middle value", () => {
    const rows = [
      row({ startedAt: 0, finishedAt: 100 }),
      row({ startedAt: 0, finishedAt: 200 }),
      row({ startedAt: 0, finishedAt: 300 }),
    ];
    expect(computeStats(rows).medianDurationMs).toBe(200);
  });

  it("returns null median when no row has both startedAt and finishedAt", () => {
    const rows = [row({ startedAt: 0 }), row({ finishedAt: 100 }), row({})];
    expect(computeStats(rows).medianDurationMs).toBeNull();
  });

  it("counts gate failures by step name, sorted by count desc then name asc", () => {
    const rows = [
      row({
        gate: [
          { name: "lint", exitCode: 1, durationMs: 5 },
          { name: "test", exitCode: 1, durationMs: 5 },
        ],
      }),
      row({
        gate: [
          { name: "lint", exitCode: 2, durationMs: 5 },
          { name: "test", exitCode: 0, durationMs: 5 },
        ],
      }),
    ];
    expect(computeStats(rows).gateFailures).toEqual([
      { name: "lint", count: 2 },
      { name: "test", count: 1 },
    ]);
  });
});

/** A real sha256 digest, the only shape an artifact hash ever takes. */
const HASH = "d".repeat(64);

describe("parseRoute", () => {
  it("maps '/' to the page route", () => {
    expect(parseRoute("/")).toEqual({ kind: "page" });
  });

  it("maps '' to the page route", () => {
    expect(parseRoute("")).toEqual({ kind: "page" });
  });

  it("maps '/api/runs' to the runs route", () => {
    expect(parseRoute("/api/runs")).toEqual({ kind: "runs" });
  });

  it("maps '/api/runs/<id>' to the run route", () => {
    expect(parseRoute("/api/runs/abc")).toEqual({ kind: "run", id: "abc" });
  });

  it("maps '/api/runs/<id>/events' to the events route", () => {
    expect(parseRoute("/api/runs/abc/events")).toEqual({
      kind: "events",
      id: "abc",
    });
  });

  it("maps '/api/runs/<id>/pr-status' to the prStatus route", () => {
    expect(parseRoute("/api/runs/abc/pr-status")).toEqual({
      kind: "prStatus",
      id: "abc",
    });
  });

  it("decodes a URI-encoded run id on the prStatus route", () => {
    expect(parseRoute("/api/runs/TJ%2D1/pr-status")).toEqual({
      kind: "prStatus",
      id: "TJ-1",
    });
  });

  it("maps '/api/runs/<id>/queue-ci-fix' to the queueCiFix route", () => {
    expect(parseRoute("/api/runs/abc/queue-ci-fix")).toEqual({
      kind: "queueCiFix",
      id: "abc",
    });
  });

  it("maps '/api/stats' to the stats route", () => {
    expect(parseRoute("/api/stats")).toEqual({ kind: "stats" });
  });

  it("maps '/api/control' to the control route", () => {
    expect(parseRoute("/api/control")).toEqual({ kind: "control" });
  });

  it("maps '/api/artifacts/<hash>' to the artifact route", () => {
    expect(parseRoute(`/api/artifacts/${HASH}`)).toEqual({
      kind: "artifact",
      hash: HASH,
    });
  });

  it("decodes a URI-encoded run id", () => {
    expect(parseRoute("/api/runs/TJ%2D1")).toEqual({ kind: "run", id: "TJ-1" });
  });

  it("still decodes a percent-encoded artifact hash", () => {
    // `%64` is "d". Decoding has to keep happening; it is only the values that
    // survive it that changed.
    expect(parseRoute(`/api/artifacts/%64${HASH.slice(1)}`)).toEqual({
      kind: "artifact",
      hash: HASH,
    });
  });

  it("refuses an artifact hash that is not a sha256 digest (TJ-1641)", () => {
    // The traversal this closed: one path segment until `decodeURIComponent`
    // turns it back into slashes, then `join` walks out of the artifacts dir.
    expect(parseRoute("/api/artifacts/..%2F..%2F..%2Fetc%2Fpasswd")).toEqual({
      kind: "notfound",
    });
    expect(parseRoute("/api/artifacts/deadbeef")).toEqual({ kind: "notfound" });
    expect(parseRoute(`/api/artifacts/${HASH.toUpperCase()}`)).toEqual({ kind: "notfound" });
  });

  it("maps an unknown run subpath to notfound", () => {
    expect(parseRoute("/api/runs/x/other")).toEqual({ kind: "notfound" });
  });

  it("maps an unknown api path to notfound", () => {
    expect(parseRoute("/api/other")).toEqual({ kind: "notfound" });
  });

  it("maps an unknown top-level path to notfound", () => {
    expect(parseRoute("/foo")).toEqual({ kind: "notfound" });
  });
});

import { describe, expect, it } from "vitest";
import { PASS_ORDER, duePasses } from "../../src/loop/schedule.js";

/**
 * Oracle: specs/watch-all-passes.spec.md (TJ-1664), "When a pass is due".
 */
const MINUTE = 60_000;

describe("duePasses", () => {
  it("always runs the fix queue: that is what --interval has always meant", () => {
    expect(duePasses({ now: 0, intervals: {}, lastRunAt: {} })).toEqual(["fix"]);
    expect(
      duePasses({ now: 10 * MINUTE, intervals: {}, lastRunAt: { respond: 10 * MINUTE } }),
    ).toEqual(["fix"]);
  });

  it("never schedules a pass with no interval, however long it has been", () => {
    expect(duePasses({ now: 10 ** 9, intervals: {}, lastRunAt: {} })).toEqual(["fix"]);
  });

  it("runs a configured pass that has never run, so startup picks up waiting work", () => {
    expect(
      duePasses({ now: 0, intervals: { respond: 5 * MINUTE, triage: 30 * MINUTE }, lastRunAt: {} }),
    ).toEqual(["fix", "respond", "triage"]);
  });

  it("holds a pass back until its own interval has elapsed", () => {
    const intervals = { respond: 5 * MINUTE };
    expect(duePasses({ now: 4 * MINUTE, intervals, lastRunAt: { respond: 0 } })).toEqual(["fix"]);
    expect(duePasses({ now: 5 * MINUTE, intervals, lastRunAt: { respond: 0 } })).toEqual([
      "fix",
      "respond",
    ]);
  });

  it("treats exactly one interval as due, not one tick late", () => {
    expect(
      duePasses({ now: 300_000, intervals: { triage: 300_000 }, lastRunAt: { triage: 0 } }),
    ).toContain("triage");
  });

  it("schedules each pass on its own clock", () => {
    // Respond every 5m, triage every 30m, 10 minutes since both last ran.
    const due = duePasses({
      now: 10 * MINUTE,
      intervals: { respond: 5 * MINUTE, triage: 30 * MINUTE },
      lastRunAt: { respond: 0, triage: 0 },
    });
    expect(due).toEqual(["fix", "respond"]);
  });

  it("returns passes in PASS_ORDER, so a tick runs fix before respond before triage before learn before release", () => {
    const due = duePasses({
      now: MINUTE,
      intervals: { triage: 1, respond: 1, learn: 1, release: true },
      lastRunAt: {},
    });
    expect(due).toEqual([...PASS_ORDER]);
  });

  it("never schedules release when it is not wired up", () => {
    expect(duePasses({ now: 10 ** 9, intervals: {}, lastRunAt: {} })).toEqual(["fix"]);
  });

  it("schedules release on every tick once wired up, with no interval to wait out", () => {
    expect(duePasses({ now: 0, intervals: { release: true }, lastRunAt: {} })).toEqual([
      "fix",
      "release",
    ]);
    expect(duePasses({ now: 10 * MINUTE, intervals: { release: true }, lastRunAt: {} })).toEqual([
      "fix",
      "release",
    ]);
  });

  it("is stable when a pass ran in the future (a clock that jumped back)", () => {
    // Not due, rather than due-forever or crashing: the next tick after the
    // clock settles picks it up.
    expect(
      duePasses({
        now: 0,
        intervals: { respond: 5 * MINUTE },
        lastRunAt: { respond: 10 * MINUTE },
      }),
    ).toEqual(["fix"]);
  });
});

import { describe, expect, it } from "vitest";
import {
  backoffMs,
  decideRetry,
  failureStreak,
  giveUpReason,
  resolveRetryGuardrails,
} from "../../src/loop/retry.js";
import type { RunRow } from "../../src/store/events.js";

// Written directly from specs/failing-item-backoff.spec.md, not from the
// implementation.

const GUARDRAILS = {
  maxFailures: 3,
  maxTransientFailures: 5,
  backoffBaseMs: 1000,
  backoffCapMs: 8000,
};

function row(overrides: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: overrides.runId ?? `run-${Math.random()}`,
    gate: [],
    artifacts: [],
    events: 1,
    ...overrides,
  };
}

function failedRow(finishedAt: number, failureKind?: "transient" | "persistent"): RunRow {
  return row({
    state: "failed",
    startedAt: finishedAt - 10,
    finishedAt,
    ...(failureKind ? { failureKind } : {}),
  });
}

describe("failureStreak", () => {
  it("returns an empty streak for no rows", () => {
    expect(failureStreak([])).toEqual([]);
  });

  it("collects consecutive failed rows, most recent first", () => {
    const rows = [failedRow(1000), failedRow(2000), failedRow(3000)];
    const streak = failureStreak(rows);
    expect(streak.map((r) => r.finishedAt)).toEqual([3000, 2000, 1000]);
  });

  it("sorts unordered input before scanning", () => {
    const rows = [failedRow(3000), failedRow(1000), failedRow(2000)];
    const streak = failureStreak(rows);
    expect(streak.map((r) => r.finishedAt)).toEqual([3000, 2000, 1000]);
  });

  it("stops at the first non-failed row", () => {
    const rows = [
      failedRow(3000),
      failedRow(2000),
      row({ state: "done", finishedAt: 1000 }),
      failedRow(500),
    ];
    const streak = failureStreak(rows);
    expect(streak.map((r) => r.finishedAt)).toEqual([3000, 2000]);
  });

  it("treats a row with no state as ending the streak", () => {
    const rows = [failedRow(3000), row({ finishedAt: 2000 }), failedRow(1000)];
    const streak = failureStreak(rows);
    expect(streak.map((r) => r.finishedAt)).toEqual([3000]);
  });

  it("treats an abandoned row as ending the streak", () => {
    const rows = [failedRow(3000), row({ state: "abandoned", finishedAt: 2000 }), failedRow(1000)];
    expect(failureStreak(rows).map((r) => r.finishedAt)).toEqual([3000]);
  });
});

describe("backoffMs", () => {
  it("is zero for attempt 0 or negative", () => {
    expect(backoffMs(0, 1000, 8000)).toBe(0);
    expect(backoffMs(-1, 1000, 8000)).toBe(0);
  });

  it("is the base delay for attempt 1", () => {
    expect(backoffMs(1, 1000, 8000)).toBe(1000);
  });

  it("doubles per attempt", () => {
    expect(backoffMs(2, 1000, 8000)).toBe(2000);
    expect(backoffMs(3, 1000, 8000)).toBe(4000);
  });

  it("caps at capMs", () => {
    expect(backoffMs(10, 1000, 8000)).toBe(8000);
  });
});

describe("decideRetry", () => {
  const now = 100_000;

  it("is ready with no prior failures", () => {
    const decision = decideRetry([], now, GUARDRAILS);
    expect(decision).toEqual({ action: "ready", persistentFailures: 0, transientFailures: 0 });
  });

  it("waits when the backoff has not elapsed since the last failure", () => {
    const rows = [failedRow(now - 500, "persistent")]; // backoff for attempt 1 is 1000ms
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision.action).toBe("waiting");
    expect(decision.nextAttemptAt).toBe(now - 500 + 1000);
  });

  it("is ready once the backoff has elapsed", () => {
    const rows = [failedRow(now - 1000, "persistent")];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision.action).toBe("ready");
  });

  it("gives up once persistent failures reach max_failures, even mid-backoff", () => {
    const rows = [
      failedRow(now - 1, "persistent"),
      failedRow(now - 5000, "persistent"),
      failedRow(now - 9000, "persistent"),
    ];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision).toEqual({ action: "giveUp", persistentFailures: 3, transientFailures: 0 });
  });

  it("gives up once transient failures reach max_transient_failures, independent of persistent count", () => {
    const rows = [
      failedRow(now - 1, "transient"),
      failedRow(now - 100, "transient"),
      failedRow(now - 200, "transient"),
      failedRow(now - 300, "transient"),
      failedRow(now - 400, "transient"),
    ];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision).toEqual({ action: "giveUp", persistentFailures: 0, transientFailures: 5 });
  });

  it("counts persistent and transient failures independently in a mixed streak", () => {
    const rows = [
      failedRow(now - 1, "persistent"),
      failedRow(now - 100, "transient"),
      failedRow(now - 200, "persistent"),
      failedRow(now - 300, "transient"),
    ];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision.persistentFailures).toBe(2);
    expect(decision.transientFailures).toBe(2);
    expect(decision.action).not.toBe("giveUp");
  });

  it("treats a row with no failureKind as persistent (safe default for pre-existing history)", () => {
    const rows = [failedRow(now - 1), failedRow(now - 100), failedRow(now - 200)];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision).toEqual({ action: "giveUp", persistentFailures: 3, transientFailures: 0 });
  });

  it("clears the count after a success: a done row after failures resets to ready", () => {
    const rows = [
      row({ state: "done", finishedAt: now - 1 }),
      failedRow(now - 100, "persistent"),
      failedRow(now - 200, "persistent"),
      failedRow(now - 300, "persistent"),
    ];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision).toEqual({ action: "ready", persistentFailures: 0, transientFailures: 0 });
  });

  it("clears the count after an abandoned row, so a human-requeued item starts fresh", () => {
    const rows = [
      row({ state: "abandoned", finishedAt: now - 1 }),
      failedRow(now - 100, "persistent"),
      failedRow(now - 200, "persistent"),
      failedRow(now - 300, "persistent"),
    ];
    const decision = decideRetry(rows, now, GUARDRAILS);
    expect(decision.action).toBe("ready");
  });
});

describe("resolveRetryGuardrails", () => {
  it("falls back to the documented defaults when guardrails fields are unset", () => {
    const resolved = resolveRetryGuardrails({
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    });
    expect(resolved).toEqual({
      maxFailures: 3,
      maxTransientFailures: 5,
      backoffBaseMs: 10 * 60_000,
      backoffCapMs: 4 * 3_600_000,
    });
  });

  it("uses explicit guardrail values when set", () => {
    const resolved = resolveRetryGuardrails({
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
      maxFailures: 1,
      maxTransientFailures: 2,
      retryBackoffMs: 111,
      retryBackoffCapMs: 222,
    });
    expect(resolved).toEqual({
      maxFailures: 1,
      maxTransientFailures: 2,
      backoffBaseMs: 111,
      backoffCapMs: 222,
    });
  });
});

describe("giveUpReason", () => {
  it("names the persistent allowance when that is what was exhausted", () => {
    const reason = giveUpReason(
      { action: "giveUp", persistentFailures: 3, transientFailures: 1 },
      GUARDRAILS,
    );
    expect(reason).toContain("3 failed run(s)");
    expect(reason).not.toContain("transient");
  });

  it("names the transient allowance when that is what was exhausted", () => {
    const reason = giveUpReason(
      { action: "giveUp", persistentFailures: 1, transientFailures: 5 },
      GUARDRAILS,
    );
    expect(reason).toContain("5 transient");
  });

  it("names both when both allowances were exhausted", () => {
    const reason = giveUpReason(
      { action: "giveUp", persistentFailures: 3, transientFailures: 5 },
      GUARDRAILS,
    );
    expect(reason).toContain("3 failed run(s)");
    expect(reason).toContain("5 transient");
  });
});

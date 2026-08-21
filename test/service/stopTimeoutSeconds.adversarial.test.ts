import { describe, expect, it } from "vitest";
import { stopTimeoutSeconds } from "../../src/service/unit.js";

/**
 * Oracle: the spec for `ghostrail start / stop / status` (TJ-1545), section
 * `stopTimeoutSeconds`, which states three rules and nothing else:
 *
 *   1. "Returns the timeout in seconds plus 300 seconds of headroom"
 *   2. "Never returns less than 600"
 *   3. "Rounds up, so a fractional second never truncates into an early kill"
 *
 * Together: max(600, ceil(timeoutMs / 1000) + 300).
 *
 * The stakes, per the spec: a manager that gives up sooner SIGKILLs a live
 * agent run, orphaning its container and leaving the tracker issue claimed by
 * a bot that no longer exists. Every case below is written so that a wrong
 * answer is a *short* answer, which is the dangerous direction.
 */

const HEADROOM = 300;
const FLOOR = 600;

describe("stopTimeoutSeconds: the 300 second headroom", () => {
  it("adds 300 to a 30 minute agent timeout", () => {
    // The spec's own worked example: with a 30 minute agent timeout, a clean
    // stop can take 30 minutes, and the agent timeout bounds the agent, not
    // the tick.
    expect(stopTimeoutSeconds(30 * 60 * 1000)).toBe(1800 + HEADROOM);
  });

  it("adds 300 to a 10 minute agent timeout", () => {
    expect(stopTimeoutSeconds(10 * 60 * 1000)).toBe(600 + HEADROOM);
  });

  it("adds 300 to an hour", () => {
    expect(stopTimeoutSeconds(60 * 60 * 1000)).toBe(3600 + HEADROOM);
  });

  it("scales with a very large timeout rather than saturating", () => {
    expect(stopTimeoutSeconds(24 * 60 * 60 * 1000)).toBe(86_400 + HEADROOM);
  });

  it("is always strictly longer than the agent timeout it was derived from", () => {
    for (const ms of [0, 1, 999, 1000, 300_000, 300_001, 1_800_000, 86_400_000]) {
      expect(stopTimeoutSeconds(ms)).toBeGreaterThan(ms / 1000);
    }
  });
});

describe("stopTimeoutSeconds: the 600 second floor", () => {
  it("returns 600 for a zero timeout", () => {
    expect(stopTimeoutSeconds(0)).toBe(FLOOR);
  });

  it("returns 600 for 1ms, where the raw formula would give 301", () => {
    expect(stopTimeoutSeconds(1)).toBe(FLOOR);
  });

  it("returns 600 for 999ms", () => {
    expect(stopTimeoutSeconds(999)).toBe(FLOOR);
  });

  it("returns 600 for 1000ms", () => {
    expect(stopTimeoutSeconds(1000)).toBe(FLOOR);
  });

  it("returns 600 for 1001ms", () => {
    expect(stopTimeoutSeconds(1001)).toBe(FLOOR);
  });

  it("returns 600 at the exact point where the floor and the formula meet", () => {
    // 300_000ms -> 300 + 300 = 600.
    expect(stopTimeoutSeconds(300_000)).toBe(FLOOR);
  });

  it("never dips under 600 anywhere below the meeting point", () => {
    for (const ms of [0, 1, 2, 500, 999, 1000, 60_000, 299_000, 299_999, 300_000]) {
      expect(stopTimeoutSeconds(ms)).toBeGreaterThanOrEqual(FLOOR);
    }
  });
});

describe("stopTimeoutSeconds: rounding is UP, never truncation", () => {
  it("goes to 601 for one millisecond past the meeting point", () => {
    // 300_001ms is 300.001s. Truncating gives 600; rounding up gives 601.
    // The truncating answer is the one that kills a live agent early.
    expect(stopTimeoutSeconds(300_001)).toBe(601);
  });

  it("goes to 601 for 300_999ms, the last millisecond of that second", () => {
    expect(stopTimeoutSeconds(300_999)).toBe(601);
  });

  it("stays at 601 for the whole second, then steps at 301_001ms", () => {
    expect(stopTimeoutSeconds(301_000)).toBe(601);
    expect(stopTimeoutSeconds(301_001)).toBe(602);
  });

  it("rounds up a fractional second in the middle of the range", () => {
    expect(stopTimeoutSeconds(1_800_001)).toBe(2101);
    expect(stopTimeoutSeconds(1_800_999)).toBe(2101);
    expect(stopTimeoutSeconds(1_801_000)).toBe(2101);
  });

  it("rounds up a fractional millisecond too", () => {
    // 3_600_500.7ms is 3600.5007s -> 3601 -> 3901.
    expect(stopTimeoutSeconds(3_600_500.7)).toBe(3901);
    expect(stopTimeoutSeconds(3_600_000.1)).toBe(3901);
  });

  it("does not round a whole second up to the next one", () => {
    // Rounding up must be a ceiling, not an unconditional +1.
    expect(stopTimeoutSeconds(3_600_000)).toBe(3900);
  });
});

describe("stopTimeoutSeconds: the result is a usable TimeoutStopSec", () => {
  const inputs = [0, 1, 999, 1000, 1001, 300_000, 300_001, 1_800_000, 3_600_500.7, 86_400_000];

  it.each(inputs)("returns an integer for %d ms", (ms) => {
    const seconds = stopTimeoutSeconds(ms);

    expect(Number.isInteger(seconds)).toBe(true);
  });

  it.each(inputs)("returns a finite number at least 600 for %d ms", (ms) => {
    const seconds = stopTimeoutSeconds(ms);

    expect(Number.isFinite(seconds)).toBe(true);
    expect(seconds).toBeGreaterThanOrEqual(FLOOR);
  });

  it("never goes down as the agent timeout goes up", () => {
    const ascending = [0, 1, 1000, 299_999, 300_000, 300_001, 1_800_000, 86_400_000];
    const results: number[] = ascending.map((ms) => stopTimeoutSeconds(ms));

    for (let i = 1; i < results.length; i += 1) {
      expect(results[i]).toBeGreaterThanOrEqual(results[i - 1] as number);
    }
  });

  it("is deterministic", () => {
    expect(stopTimeoutSeconds(1_800_000)).toBe(stopTimeoutSeconds(1_800_000));
  });
});

describe("stopTimeoutSeconds: inputs the spec does not describe", () => {
  // The spec derives the stop timeout from `[guardrails].timeout` in
  // milliseconds and says nothing about what a negative, NaN, or infinite
  // timeout should produce. Asserting a behavior here would be inventing an
  // oracle, so these stay skipped pending a decision.
  // The spec now makes this total: a value the caller should never pass still
  // has to render a number systemd accepts, because TimeoutStopSec=NaN would
  // make it reject the whole unit.
  it("clamps a negative timeout to the floor", () => {
    expect(stopTimeoutSeconds(-1)).toBe(FLOOR);
    expect(stopTimeoutSeconds(-999_999)).toBe(FLOOR);
  });

  it("falls back to the floor for NaN", () => {
    expect(stopTimeoutSeconds(Number.NaN)).toBe(FLOOR);
  });

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "falls back to the floor for %p",
    (value) => {
      expect(stopTimeoutSeconds(value)).toBe(FLOOR);
    },
  );

  it("always returns a finite integer, whatever it is given", () => {
    for (const value of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) {
      const out = stopTimeoutSeconds(value);
      expect(Number.isInteger(out)).toBe(true);
      expect(Number.isFinite(out)).toBe(true);
    }
  });
});

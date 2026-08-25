import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { backoffMs, decideRetry } from "../../src/loop/retry.js";
import type { RunRow } from "../../src/store/events.js";

// Property tests for the invariants specs/failing-item-backoff.spec.md states
// generically ("never decreases", "never waits past its own deadline",
// "give-up wins once the allowance is gone"), rather than for specific
// examples.

const attempt = fc.integer({ min: 0, max: 64 });
const baseMs = fc.integer({ min: 1, max: 1_000_000 });
const capMs = fc.integer({ min: 1, max: 1_000_000 });

describe("backoffMs (property)", () => {
  it("never exceeds the cap", () => {
    fc.assert(
      fc.property(attempt, baseMs, capMs, (n, base, cap) => {
        expect(backoffMs(n, base, cap)).toBeLessThanOrEqual(cap);
      }),
    );
  });

  it("is non-decreasing as the attempt count grows", () => {
    fc.assert(
      fc.property(attempt, baseMs, capMs, (n, base, cap) => {
        expect(backoffMs(n + 1, base, cap)).toBeGreaterThanOrEqual(backoffMs(n, base, cap));
      }),
    );
  });

  it("is never negative", () => {
    fc.assert(
      fc.property(attempt, baseMs, capMs, (n, base, cap) => {
        expect(backoffMs(n, base, cap)).toBeGreaterThanOrEqual(0);
      }),
    );
  });
});

/** A failure streak: N failed rows, each tagged persistent or transient, ending `ageMs` ago. */
const streakArb = fc
  .array(fc.constantFrom<"transient" | "persistent">("transient", "persistent"), {
    minLength: 0,
    maxLength: 12,
  })
  .chain((kinds) =>
    fc.record({
      kinds: fc.constant(kinds),
      ageMs: fc.integer({ min: 0, max: 10_000_000 }),
    }),
  );

function streakToRows(kinds: readonly ("transient" | "persistent")[], now: number): RunRow[] {
  return kinds.map((failureKind, i) => ({
    schemaVersion: 1,
    runId: `r${i}`,
    gate: [],
    artifacts: [],
    events: 1,
    state: "failed" as const,
    failureKind,
    // Oldest first in the input array; space them out so ordering is unambiguous.
    finishedAt: now - (kinds.length - i) * 1000,
  }));
}

const guardrailsArb = fc.record({
  maxFailures: fc.integer({ min: 1, max: 8 }),
  maxTransientFailures: fc.integer({ min: 1, max: 8 }),
  backoffBaseMs: fc.integer({ min: 1, max: 100_000 }),
  backoffCapMs: fc.integer({ min: 1, max: 1_000_000 }),
});

describe("decideRetry (property)", () => {
  it("gives up exactly when a counted allowance is exhausted, regardless of backoff timing", () => {
    fc.assert(
      fc.property(streakArb, guardrailsArb, ({ kinds, ageMs }, guardrails) => {
        const now = 10_000_000;
        const rows = streakToRows(kinds, now - ageMs);
        const decision = decideRetry(rows, now, guardrails);
        const persistentFailures = kinds.filter((k) => k === "persistent").length;
        const transientFailures = kinds.length - persistentFailures;
        const shouldGiveUp =
          persistentFailures >= guardrails.maxFailures ||
          transientFailures >= guardrails.maxTransientFailures;
        expect(decision.action === "giveUp").toBe(shouldGiveUp);
        expect(decision.persistentFailures).toBe(persistentFailures);
        expect(decision.transientFailures).toBe(transientFailures);
      }),
    );
  });

  it("never reports 'waiting' with a nextAttemptAt at or before now", () => {
    fc.assert(
      fc.property(streakArb, guardrailsArb, ({ kinds, ageMs }, guardrails) => {
        const now = 10_000_000;
        const rows = streakToRows(kinds, now - ageMs);
        const decision = decideRetry(rows, now, guardrails);
        if (decision.action === "waiting") {
          expect(decision.nextAttemptAt).toBeGreaterThan(now);
        }
      }),
    );
  });

  it("is ready with an empty streak, for any guardrails", () => {
    fc.assert(
      fc.property(guardrailsArb, (guardrails) => {
        expect(decideRetry([], 12345, guardrails)).toEqual({
          action: "ready",
          persistentFailures: 0,
          transientFailures: 0,
        });
      }),
    );
  });
});

import {
  DEFAULT_MAX_FAILURES,
  DEFAULT_MAX_TRANSIENT_FAILURES,
  DEFAULT_RETRY_BACKOFF_CAP_MS,
  DEFAULT_RETRY_BACKOFF_MS,
  type Guardrails,
} from "../config/schema.js";
import type { RunRow } from "../store/events.js";

/**
 * Deciding whether a failing item is claimed again this tick, made to wait, or
 * given up on — read at discovery time from the run history the store already
 * keeps, so no new bookkeeping is needed. See specs/failing-item-backoff.spec.md.
 */

export interface ResolvedRetryGuardrails {
  maxFailures: number;
  maxTransientFailures: number;
  backoffBaseMs: number;
  backoffCapMs: number;
}

/** Fill in the retry guardrails, falling back to the documented defaults for any unset field. */
export function resolveRetryGuardrails(guardrails: Guardrails): ResolvedRetryGuardrails {
  return {
    maxFailures: guardrails.maxFailures ?? DEFAULT_MAX_FAILURES,
    maxTransientFailures: guardrails.maxTransientFailures ?? DEFAULT_MAX_TRANSIENT_FAILURES,
    backoffBaseMs: guardrails.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS,
    backoffCapMs: guardrails.retryBackoffCapMs ?? DEFAULT_RETRY_BACKOFF_CAP_MS,
  };
}

export type RetryAction = "ready" | "waiting" | "giveUp";

export interface RetryDecision {
  action: RetryAction;
  persistentFailures: number;
  transientFailures: number;
  /** Only set when `action` is "waiting": the epoch-ms this item becomes eligible again. */
  nextAttemptAt?: number;
}

/**
 * An item's run rows, most-recent-first, up to but not including the first row
 * whose state is not "failed". A row with no state (e.g. a crash mid-run, never
 * folded an outcome) also ends the streak: unknown is not a counted failure.
 */
export function failureStreak(rows: readonly RunRow[]): RunRow[] {
  const sorted = [...rows].sort(
    (a, b) => (b.finishedAt ?? b.startedAt ?? 0) - (a.finishedAt ?? a.startedAt ?? 0),
  );
  const streak: RunRow[] = [];
  for (const row of sorted) {
    if (row.state !== "failed") break;
    streak.push(row);
  }
  return streak;
}

/** Exponential backoff for a 1-based attempt count: `baseMs * 2^(attempt - 1)`, capped at `capMs`. */
export function backoffMs(attempt: number, baseMs: number, capMs: number): number {
  if (attempt <= 0) return 0;
  return Math.min(capMs, baseMs * 2 ** (attempt - 1));
}

/**
 * Whether an item with this run history should be claimed now ("ready"), made
 * to wait out a widening backoff ("waiting"), or given up on ("giveUp").
 *
 * Persistent and transient failures are counted separately (each against its
 * own allowance in `guardrails`), so a run of transient flakes cannot spend
 * down the allowance a genuine dead end needs, and a genuine dead end cannot
 * hide behind a transient-failure allowance meant for flakes. Give-up wins
 * over backoff: once either allowance is exhausted, `nextAttemptAt` no longer
 * matters.
 *
 * The streak (and so the counts) resets at the first non-"failed" row, so an
 * item that fails and then succeeds — or that a human sends back into the
 * pool after a give-up — starts counting from zero again.
 */
export function decideRetry(
  rows: readonly RunRow[],
  now: number,
  guardrails: ResolvedRetryGuardrails,
): RetryDecision {
  const streak = failureStreak(rows);
  const persistentFailures = streak.filter((row) => row.failureKind !== "transient").length;
  const transientFailures = streak.length - persistentFailures;

  if (
    persistentFailures >= guardrails.maxFailures ||
    transientFailures >= guardrails.maxTransientFailures
  ) {
    return { action: "giveUp", persistentFailures, transientFailures };
  }

  const mostRecent = streak[0];
  if (mostRecent === undefined) {
    return { action: "ready", persistentFailures, transientFailures };
  }
  const since = mostRecent.finishedAt ?? mostRecent.startedAt ?? now;
  const nextAttemptAt =
    since + backoffMs(streak.length, guardrails.backoffBaseMs, guardrails.backoffCapMs);
  return nextAttemptAt <= now
    ? { action: "ready", persistentFailures, transientFailures }
    : { action: "waiting", persistentFailures, transientFailures, nextAttemptAt };
}

/** The tracker comment explaining a give-up, naming what was exhausted. */
export function giveUpReason(decision: RetryDecision, guardrails: ResolvedRetryGuardrails): string {
  const parts: string[] = [];
  if (decision.persistentFailures >= guardrails.maxFailures) {
    parts.push(`${decision.persistentFailures} failed run(s)`);
  }
  if (decision.transientFailures >= guardrails.maxTransientFailures) {
    parts.push(`${decision.transientFailures} transient (provisioning/timeout) failure(s)`);
  }
  const tally = parts.length > 0 ? parts.join(" and ") : "too many failed attempts";
  return `The factory gave up on this item after ${tally} and will not retry it automatically. A human needs to look at it.`;
}

import { type RunRow, displayState } from "../store/events.js";

export interface Stats {
  total: number;
  /** Count of runs per outcome state; runs with no state yet are "in-progress". */
  byState: Record<string, number>;
  /** Runs that opened a PR. */
  prCount: number;
  /** done / (runs that reached a terminal state), 0 when there are none. */
  successRate: number;
  /** Median finishedAt-startedAt over settled (finished) runs that have both, or null. */
  medianDurationMs: number | null;
  /** Gate step names that failed, with counts, most-frequent first. */
  gateFailures: { name: string; count: number }[];
}

/** Median of a numeric list (average of the two middles for even length); null if empty. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  return lo !== undefined && hi !== undefined ? (lo + hi) / 2 : null;
}

/**
 * Whether a run row is settled (not currently in flight). A row without a
 * terminal `state` has never finished; a row with `outcomes` whose `finishedAt`
 * has advanced past its latest outcome timestamp is mid-pass (for example, a
 * continued `respond` pass reusing an existing `runId`). Legacy rows without
 * `outcomes` fall back to `state !== undefined`.
 */
function isSettled(row: RunRow): boolean {
  if (row.state === undefined) return false;
  if (row.outcomes !== undefined && row.outcomes.length > 0) {
    if (row.finishedAt === undefined) return false;
    let maxOutcomeTs = Number.NEGATIVE_INFINITY;
    for (const outcome of row.outcomes) {
      if (outcome.ts > maxOutcomeTs) maxOutcomeTs = outcome.ts;
    }
    return maxOutcomeTs === row.finishedAt;
  }
  return true;
}

/**
 * Aggregate run rows into board statistics. Pure: depends only on the rows.
 * `byState` counts each row's state (a row with no state yet is "in-progress").
 * `successRate` is done over the runs that reached a terminal state.
 * `medianDurationMs` is over settled (finished) rows with both a start and finish.
 * `gateFailures` counts non-zero gate steps by name, most frequent first (ties broken by name).
 */
export function computeStats(rows: readonly RunRow[]): Stats {
  const byState: Record<string, number> = {};
  const durations: number[] = [];
  const gateFailCounts = new Map<string, number>();
  let prCount = 0;
  let terminal = 0;
  let done = 0;

  for (const row of rows) {
    const state = displayState(row.state);
    byState[state] = (byState[state] ?? 0) + 1;
    if (row.prNumber !== undefined) prCount++;
    if (row.state !== undefined) {
      terminal++;
      if (row.state === "done") done++;
      if (isSettled(row) && row.startedAt !== undefined && row.finishedAt !== undefined) {
        durations.push(row.finishedAt - row.startedAt);
      }
    }
    for (const step of row.gate) {
      if (step.exitCode !== 0)
        gateFailCounts.set(step.name, (gateFailCounts.get(step.name) ?? 0) + 1);
    }
  }

  const gateFailures = [...gateFailCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    total: rows.length,
    byState,
    prCount,
    successRate: terminal === 0 ? 0 : done / terminal,
    medianDurationMs: median(durations),
    gateFailures,
  };
}

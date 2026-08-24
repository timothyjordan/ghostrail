import type { RunRow } from "../store/events.js";

/**
 * Just enough of the run store for respond to find the row a PR already has.
 * A narrow port rather than the whole `RunStore`, so a caller that only reads
 * rows says exactly that.
 */
export interface RunLookup {
  listRuns(): Promise<RunRow[]>;
}

/** How recently a row was active, for picking between several matches. */
function lastActivity(row: RunRow): number {
  return row.finishedAt ?? row.startedAt ?? Number.NEGATIVE_INFINITY;
}

/**
 * The id of the run row that already covers `prNumber`, or undefined when no
 * row does.
 *
 * The fix loop sets `prNumber` on the row when it opens the PR, so this finds
 * the run that produced the pull request. Reusing its id is what makes a
 * respond pass continue that item's row instead of opening a sibling next to
 * it (see specs/respond-continues-its-run-row.spec.md).
 *
 * Several rows can match in a store written before this landed, where each
 * respond pass left a row of its own. The most recently active one wins, and
 * ties fall back to the later position, so the answer is deterministic.
 */
export function findRunIdForPr(rows: readonly RunRow[], prNumber: number): string | undefined {
  let best: RunRow | undefined;
  for (const row of rows) {
    if (row.prNumber !== prNumber) continue;
    if (best === undefined || lastActivity(row) >= lastActivity(best)) best = row;
  }
  return best?.runId;
}

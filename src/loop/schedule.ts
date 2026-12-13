/**
 * Which passes a `watch` tick should run. Pure, so the rule is testable
 * without a clock, a tracker, or a daemon. See specs/watch-all-passes.spec.md.
 */

/** The passes `watch` can run, in the order a tick runs them. */
export const PASS_ORDER = ["fix", "respond", "triage", "learn", "release"] as const;
export type PassName = (typeof PASS_ORDER)[number];

/**
 * A schedulable pass's interval, in ms. Absent means the pass is not scheduled.
 *
 * `release` has no interval of its own: it is `true` when wired up (a
 * `[release]` section is configured) and, unlike `respond`/`triage`/`learn`,
 * runs on every tick once wired, since it only ever does real work in response
 * to an explicit request and checking for one costs nothing on the ticks that
 * have none.
 */
export interface PassIntervals {
  respond?: number;
  triage?: number;
  learn?: number;
  release?: true;
}

/** When each pass last finished, in epoch millis. Absent means it has never run. */
export interface PassLastRun {
  respond?: number;
  triage?: number;
  learn?: number;
}

export interface DuePassesInput {
  now: number;
  intervals: PassIntervals;
  lastRunAt: PassLastRun;
}

/**
 * The passes due on this tick, in `PASS_ORDER`.
 *
 * `fix` is always due: it runs every base tick, which is what `--interval` has
 * always meant and what `watch` did before it ran anything else. A pass with no
 * interval is never due (its config section is absent, or its `every` is
 * `"off"`). A pass that has never run is due now, so starting `watch` picks up
 * work left while the machine was off instead of waiting out one interval.
 */
export function duePasses(input: DuePassesInput): PassName[] {
  const due: PassName[] = ["fix"];
  for (const pass of ["respond", "triage", "learn"] as const) {
    const interval = input.intervals[pass];
    if (interval === undefined) continue;
    const last = input.lastRunAt[pass];
    if (last === undefined || input.now - last >= interval) due.push(pass);
  }
  if (input.intervals.release === true) due.push("release");
  return due;
}

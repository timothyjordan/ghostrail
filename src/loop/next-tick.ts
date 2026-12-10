import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../store/atomic-write.js";

/**
 * Where a ghostrail's watch loop is in its cycle, so the dashboard can say so
 * without a live connection to the daemon: when the next base tick is due, and
 * whether one is running right now. A display convenience only: nothing in the
 * loop reads any of this back to decide when to actually tick.
 */

const NEXT_TICK_FILE = "next-tick.json";

/** The next-tick file's path inside a store directory (this repo's state dir). */
export function nextTickPath(dir: string): string {
  return join(dir, NEXT_TICK_FILE);
}

export interface TickState {
  /**
   * Epoch millis of the next scheduled tick, absent for a ghostrail that has
   * never ticked under `watch` or was last run under plain `ghostrail run`.
   */
  nextTickAt?: number;
  /**
   * Epoch millis of when the tick currently running started, absent when no
   * tick is in flight. A tick that outlasts the interval is the ordinary case
   * for an agent-backed repo, and without this the countdown reaches zero and
   * sits at "due now" for the rest of the run with nothing to say (TJ-1683).
   */
  tickStartedAt?: number;
}

/** One finite number off an unknown record, or undefined for anything else. */
function finiteAt(parsed: unknown, key: string): number | undefined {
  if (typeof parsed !== "object" || parsed === null || !(key in parsed)) return undefined;
  const value = (parsed as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The loop's cycle state, or an empty record when the file is absent,
 * unreadable, or holds anything other than the numbers it should. Each field
 * is read independently, so a half-written file still yields whatever part of
 * it does parse rather than nothing at all.
 */
export async function readTickState(dir: string): Promise<TickState> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(nextTickPath(dir), "utf8"));
  } catch {
    return {};
  }
  const nextTickAt = finiteAt(parsed, "nextTickAt");
  const tickStartedAt = finiteAt(parsed, "tickStartedAt");
  return {
    ...(nextTickAt === undefined ? {} : { nextTickAt }),
    ...(tickStartedAt === undefined ? {} : { tickStartedAt }),
  };
}

/**
 * Epoch millis of the next scheduled tick, or `undefined` when there is none
 * to read. Kept alongside {@link readTickState} for callers that want only
 * this one field.
 */
export async function readNextTickAt(dir: string): Promise<number | undefined> {
  return (await readTickState(dir)).nextTickAt;
}

/** Write the whole cycle state atomically, overwriting whatever was there. */
export async function writeTickState(dir: string, state: TickState): Promise<void> {
  await atomicWriteFile(nextTickPath(dir), `${JSON.stringify(state)}\n`);
}

/**
 * Record when the next tick is expected, and that no tick is running. Written
 * at the end of a tick: the one that just finished is over, and the next is
 * `intervalMs` away.
 */
export async function writeNextTickAt(dir: string, at: number): Promise<void> {
  await writeTickState(dir, { nextTickAt: at });
}

/**
 * Record that a tick has started, keeping whatever `nextTickAt` was already
 * there. Preserved rather than cleared so a reader still knows when this tick
 * was originally due, which is what makes "running late" visible at all.
 */
export async function markTickStarted(dir: string, at: number): Promise<void> {
  const existing = await readTickState(dir);
  await writeTickState(dir, { ...existing, tickStartedAt: at });
}

/**
 * Clear any tick-in-flight marker, keeping `nextTickAt`. Called once when
 * `watch` starts, so a process killed mid-tick cannot leave the dashboard
 * reading "ticking now" forever.
 */
export async function clearTickStarted(dir: string): Promise<void> {
  const { nextTickAt, tickStartedAt } = await readTickState(dir);
  // Nothing to clear: return before writing, so this never creates a file for a
  // ghostrail that has never ticked. Keyed on the marker and not on
  // `nextTickAt`, because a loop killed mid-tick before it ever recorded a
  // schedule is precisely the case this exists for.
  if (tickStartedAt === undefined) return;
  await writeTickState(dir, nextTickAt === undefined ? {} : { nextTickAt });
}

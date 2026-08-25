import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * When a ghostrail's watch loop expects to start its next base tick, so the
 * dashboard can show a countdown without a live connection to the daemon. A
 * display convenience only: nothing in the loop reads this back to decide
 * when to actually tick.
 */

const NEXT_TICK_FILE = "next-tick.json";

/** The next-tick file's path inside a store directory (this repo's state dir). */
export function nextTickPath(dir: string): string {
  return join(dir, NEXT_TICK_FILE);
}

/**
 * Epoch millis of the next scheduled tick, or `undefined` when the file is
 * absent, unreadable, or holds anything other than a finite number — a
 * ghostrail that has never ticked under `watch`, or was last run under plain
 * `ghostrail run`.
 */
export async function readNextTickAt(dir: string): Promise<number | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(nextTickPath(dir), "utf8"));
    const at =
      typeof parsed === "object" && parsed !== null && "nextTickAt" in parsed
        ? (parsed as { nextTickAt: unknown }).nextTickAt
        : undefined;
    return typeof at === "number" && Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

/** Record when the next tick is expected, overwriting whatever was there. */
export async function writeNextTickAt(dir: string, at: number): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(nextTickPath(dir), `${JSON.stringify({ nextTickAt: at })}\n`, "utf8");
}

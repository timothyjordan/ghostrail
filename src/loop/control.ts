import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Whether a ghostrail's watch loop should keep picking up new ticks. */
export interface ControlState {
  enabled: boolean;
}

const CONTROL_FILE = "control.json";

/** The control file's path inside a store directory (this repo's state dir). */
export function controlPath(dir: string): string {
  return join(dir, CONTROL_FILE);
}

/**
 * Read the run/pause state written for a ghostrail. Absent, unreadable, or
 * malformed data all mean "running": a watch loop that has never been touched
 * from the board must behave exactly as it did before this file existed.
 */
export async function readControl(dir: string): Promise<ControlState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(controlPath(dir), "utf8"));
    const enabled =
      typeof parsed === "object" && parsed !== null && "enabled" in parsed
        ? (parsed as { enabled: unknown }).enabled
        : undefined;
    return { enabled: typeof enabled === "boolean" ? enabled : true };
  } catch {
    return { enabled: true };
  }
}

/** Persist the run/pause state so any process reading the same directory sees it. */
export async function writeControl(dir: string, state: ControlState): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(controlPath(dir), `${JSON.stringify(state)}\n`, "utf8");
}

/**
 * Reading and writing a ghostrail's run/pause flag, behind a port.
 *
 * Separate from the run store because they are different concerns that only
 * happened to share a directory. The board used to reach through the store to
 * its `dir` to get at this, which worked exactly as long as every store was a
 * directory on this machine.
 */
export interface RunControl {
  read(): Promise<ControlState>;
  write(state: ControlState): Promise<void>;
}

/** The control flag as a file in `dir`, which is what a local ghostrail has. */
export function fileControl(dir: string): RunControl {
  return {
    read: () => readControl(dir),
    write: (state) => writeControl(dir, state),
  };
}

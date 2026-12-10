import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../store/atomic-write.js";

/**
 * A rolling, capped log of what a ghostrail's watch loop has logged, so the
 * dashboard can show recent activity without shelling out to `journalctl`.
 * Not a substitute for a real log: it caps at {@link MAX_LOG_LINES} and drops
 * the oldest lines once it does.
 */

const LOG_FILE = "watch.log";
/** Once appending pushes the file past this many lines, it's trimmed. */
const MAX_LOG_LINES = 5000;
/** What a trim keeps: the most recent lines, oldest of them dropped first. */
const TRIM_TO_LINES = 2000;
// Trimming reads and rewrites the whole file, so it only runs once the file is
// comfortably past its cap; the common append is a plain O(1) appendFile.
const TRIM_CHECK_BYTES = 512 * 1024;

/** The log file's path inside a store directory (this repo's state dir). */
export function logPath(dir: string): string {
  return join(dir, LOG_FILE);
}

/** Per-path write chain so concurrent appends and trims in one process never race. */
const logChains = new Map<string, Promise<void>>();

/** Append one line, timestamped, trimming the file afterwards if it has grown large. */
export function appendLog(dir: string, message: string, now = Date.now()): Promise<void> {
  const path = logPath(dir);
  const prev = logChains.get(path) ?? Promise.resolve();
  const next = prev.then(
    () => appendAndTrim(dir, path, message, now),
    () => appendAndTrim(dir, path, message, now),
  );
  const settled = next.catch(() => {});
  logChains.set(path, settled);
  void settled.finally(() => {
    if (logChains.get(path) === settled) {
      logChains.delete(path);
    }
  });
  return next;
}

async function appendAndTrim(
  dir: string,
  path: string,
  message: string,
  now: number,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const line = `${new Date(now).toISOString()} ${message.replace(/\r?\n/g, " ")}\n`;
  await appendFile(path, line, "utf8");
  await trimIfLarge(path);
}

async function trimIfLarge(path: string): Promise<void> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return;
  }
  if (size < TRIM_CHECK_BYTES) return;
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return;
  }
  const lines = raw.split("\n").filter((line) => line.length > 0);
  if (lines.length <= MAX_LOG_LINES) return;
  await atomicWriteFile(path, `${lines.slice(-TRIM_TO_LINES).join("\n")}\n`);
}

export interface LogPage {
  /** Up to `limit` most recent lines, oldest first. */
  lines: string[];
  /** How many lines are currently on disk (after the last trim). */
  total: number;
}

/** The most recent `limit` lines, oldest first, or all of them when there are fewer. */
export async function readLog(dir: string, limit: number): Promise<LogPage> {
  let raw: string;
  try {
    raw = await readFile(logPath(dir), "utf8");
  } catch {
    return { lines: [], total: 0 };
  }
  const lines = raw.split("\n").filter((line) => line.length > 0);
  const bounded = Math.max(0, limit);
  return { lines: lines.slice(Math.max(0, lines.length - bounded)), total: lines.length };
}

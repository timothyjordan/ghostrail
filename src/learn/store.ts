import { readFile } from "node:fs/promises";
import { atomicWriteFile } from "../store/atomic-write.js";

export type RecordedLearnState = "learned" | "noop" | "blocked" | "failed";

/** Persisted outcome for one learn inputs key so unchanged candidates do not loop. */
export interface LearnStateEntry {
  state: RecordedLearnState;
  /** Epoch milliseconds when this outcome was recorded. */
  updatedAt: number;
  /** Consecutive attempts recorded for this exact inputs key. */
  attempts: number;
  summary?: string;
}

/** Persistent per-key outcome store for `ghostrail learn`. */
export interface LearnStateStore {
  get(key: string): Promise<LearnStateEntry | undefined>;
  set(key: string, entry: LearnStateEntry): Promise<void>;
}

/** Retry failed keys at most this many times before skipping until inputs change. */
export const DEFAULT_LEARN_MAX_FAILED_ATTEMPTS = 2;

/** Minimum delay before retrying a failed key (1 hour). */
export const DEFAULT_LEARN_FAILED_BACKOFF_MS = 60 * 60_000;

export interface ShouldSkipOptions {
  now: number;
  maxFailedAttempts?: number;
  failedBackoffMs?: number;
}

/**
 * True when a previously recorded outcome for `key` should suppress re-running
 * the learn agent until the candidate's inputs (and therefore `key`) change.
 *
 * `learned`, `noop`, and `blocked` are terminal for that key. `failed` backs
 * off for `failedBackoffMs` and stops permanently once `maxFailedAttempts` is
 * reached so failing candidates never burn budget on every watch interval or
 * starve later candidates past `max_items_per_run`.
 */
export function shouldSkipRecordedOutcome(
  entry: LearnStateEntry | undefined,
  options: ShouldSkipOptions,
): boolean {
  if (entry === undefined) return false;
  if (entry.state === "learned" || entry.state === "noop" || entry.state === "blocked") {
    return true;
  }
  const maxAttempts = options.maxFailedAttempts ?? DEFAULT_LEARN_MAX_FAILED_ATTEMPTS;
  if (entry.attempts >= maxAttempts) return true;
  const backoffMs = options.failedBackoffMs ?? DEFAULT_LEARN_FAILED_BACKOFF_MS;
  return options.now - entry.updatedAt < backoffMs;
}

/** In-memory learn state store, for tests and ephemeral runs. */
export class MemoryLearnStateStore implements LearnStateStore {
  private readonly entries = new Map<string, LearnStateEntry>();

  get(key: string): Promise<LearnStateEntry | undefined> {
    return Promise.resolve(this.entries.get(key));
  }

  set(key: string, entry: LearnStateEntry): Promise<void> {
    this.entries.set(key, entry);
    return Promise.resolve();
  }
}

function isValidEntry(value: unknown): value is LearnStateEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const validState =
    record.state === "learned" ||
    record.state === "noop" ||
    record.state === "blocked" ||
    record.state === "failed";
  if (!validState) return false;
  if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) return false;
  if (
    typeof record.attempts !== "number" ||
    !Number.isInteger(record.attempts) ||
    record.attempts < 1
  ) {
    return false;
  }
  return record.summary === undefined || typeof record.summary === "string";
}

/**
 * Atomic JSON-file learn state store keyed by inputs SHA. Reads tolerate a
 * missing or corrupt file (treated as empty); writes are serialized via a
 * promise chain and persisted atomically.
 */
export class FileLearnStateStore implements LearnStateStore {
  private readonly path: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async get(key: string): Promise<LearnStateEntry | undefined> {
    const map = await this.read();
    const entry = map[key];
    return isValidEntry(entry) ? entry : undefined;
  }

  set(key: string, entry: LearnStateEntry): Promise<void> {
    const next = this.writes.then(
      () => this.write(key, entry),
      () => this.write(key, entry),
    );
    this.writes = next.catch(() => {});
    return next;
  }

  private async write(key: string, entry: LearnStateEntry): Promise<void> {
    const map = await this.read();
    map[key] = entry;
    await atomicWriteFile(this.path, `${JSON.stringify(map, null, 2)}\n`);
  }

  private async read(): Promise<Record<string, LearnStateEntry>> {
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, LearnStateEntry> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (isValidEntry(v)) out[k] = v;
        }
        return out;
      }
    } catch {
      // missing or malformed: start empty
    }
    return {};
  }
}

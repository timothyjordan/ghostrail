import { readFile } from "node:fs/promises";
import { atomicWriteFile } from "../store/atomic-write.js";
import type { LearnCandidate, LearnFileDiff } from "./discover.js";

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

/**
 * Cheap per-candidate cache keyed by item identifier so unchanged, already-handled
 * candidates skip GitHub/tracker comment fetches until either their git diff
 * changes or `DEFAULT_LEARN_COMMENT_REFRESH_MS` elapses.
 */
export interface LearnCandidateCache {
  gitFingerprint: string;
  lastKey: string;
  /** Epoch milliseconds when comments and forge idempotency were last checked. */
  checkedAt: number;
}

/**
 * Cached discovery snapshot keyed by inspected ref tip SHA and learn config
 * hash so repeated ticks (and read-only `--dry-run` inspections) with no new
 * commits on `origin/<base>` skip full git history discovery.
 */
export interface LearnDiscoveryCache {
  refSha: string;
  configHash: string;
  discoveredAt: number;
  candidates: LearnCandidate[];
}

/** Persistent per-key outcome, candidate-check, and discovery cache for `ghostrail learn`. */
export interface LearnStateStore {
  get(key: string): Promise<LearnStateEntry | undefined>;
  set(key: string, entry: LearnStateEntry): Promise<void>;
  getCandidate?(identifier: string): Promise<LearnCandidateCache | undefined>;
  setCandidate?(identifier: string, cache: LearnCandidateCache): Promise<void>;
  getDiscovery?(): Promise<LearnDiscoveryCache | undefined>;
  setDiscovery?(cache: LearnDiscoveryCache): Promise<void>;
}

/** Retry failed keys at most this many times before skipping until inputs change. */
export const DEFAULT_LEARN_MAX_FAILED_ATTEMPTS = 2;

/** Minimum delay before retrying a failed key (1 hour). */
export const DEFAULT_LEARN_FAILED_BACKOFF_MS = 60 * 60_000;

/** How long a handled candidate with unchanged git inputs skips comment polling (6 hours). */
export const DEFAULT_LEARN_COMMENT_REFRESH_MS = 6 * 60 * 60_000;

/** How long an unchanged ref-tip discovery snapshot stays valid before re-checking lookback aging (6 hours). */
export const DEFAULT_LEARN_DISCOVERY_TTL_MS = 6 * 60 * 60_000;

/** Maximum combined blob+diff byte size stored in the discovery cache (2 MiB). */
export const MAX_DISCOVERY_CACHE_BYTES = 2 * 1024 * 1024;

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
  private readonly candidates = new Map<string, LearnCandidateCache>();
  private discovery: LearnDiscoveryCache | undefined;

  get(key: string): Promise<LearnStateEntry | undefined> {
    return Promise.resolve(this.entries.get(key));
  }

  set(key: string, entry: LearnStateEntry): Promise<void> {
    this.entries.set(key, entry);
    return Promise.resolve();
  }

  getCandidate(identifier: string): Promise<LearnCandidateCache | undefined> {
    return Promise.resolve(this.candidates.get(identifier));
  }

  setCandidate(identifier: string, cache: LearnCandidateCache): Promise<void> {
    this.candidates.set(identifier, cache);
    return Promise.resolve();
  }

  getDiscovery(): Promise<LearnDiscoveryCache | undefined> {
    return Promise.resolve(this.discovery);
  }

  setDiscovery(cache: LearnDiscoveryCache): Promise<void> {
    this.discovery = cache;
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

function isValidCandidateCache(value: unknown): value is LearnCandidateCache {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.gitFingerprint === "string" &&
    record.gitFingerprint.length > 0 &&
    typeof record.lastKey === "string" &&
    record.lastKey.length > 0 &&
    typeof record.checkedAt === "number" &&
    Number.isFinite(record.checkedAt)
  );
}

function isValidFileDiff(value: unknown): value is LearnFileDiff {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.path === "string" &&
    record.path.length > 0 &&
    typeof record.baselineSha === "string" &&
    record.baselineSha.length > 0 &&
    typeof record.latestSha === "string" &&
    record.latestSha.length > 0 &&
    typeof record.baselineBlob === "string" &&
    (record.mode === "clean" || record.mode === "filtered") &&
    typeof record.diff === "string"
  );
}

function isValidLearnCandidate(value: unknown): value is LearnCandidate {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.identifier !== "string" || record.identifier.length === 0) return false;
  if (typeof record.branch !== "string" || record.branch.length === 0) return false;
  if (
    record.mergePrNumber !== undefined &&
    (typeof record.mergePrNumber !== "number" ||
      !Number.isInteger(record.mergePrNumber) ||
      record.mergePrNumber <= 0)
  ) {
    return false;
  }
  return Array.isArray(record.files) && record.files.every(isValidFileDiff);
}

function isValidDiscoveryCache(value: unknown): value is LearnDiscoveryCache {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.refSha === "string" &&
    record.refSha.length > 0 &&
    typeof record.configHash === "string" &&
    record.configHash.length > 0 &&
    typeof record.discoveredAt === "number" &&
    Number.isFinite(record.discoveredAt) &&
    Array.isArray(record.candidates) &&
    record.candidates.every(isValidLearnCandidate)
  );
}

interface PersistedLearnState {
  keys: Record<string, LearnStateEntry>;
  candidates: Record<string, LearnCandidateCache>;
  discovery?: LearnDiscoveryCache;
}

/**
 * Atomic JSON-file learn state store keyed by inputs SHA plus per-candidate
 * git-fingerprint cache and ref-tip discovery snapshot. Reads tolerate missing,
 * legacy flat-map, or corrupt files; writes are serialized via a promise chain
 * and persisted atomically.
 */
export class FileLearnStateStore implements LearnStateStore {
  private readonly path: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async get(key: string): Promise<LearnStateEntry | undefined> {
    const data = await this.read();
    return data.keys[key];
  }

  set(key: string, entry: LearnStateEntry): Promise<void> {
    return this.enqueue(async () => {
      const data = await this.read();
      data.keys[key] = entry;
      await atomicWriteFile(this.path, `${JSON.stringify(data, null, 2)}\n`);
    });
  }

  async getCandidate(identifier: string): Promise<LearnCandidateCache | undefined> {
    const data = await this.read();
    return data.candidates[identifier];
  }

  setCandidate(identifier: string, cache: LearnCandidateCache): Promise<void> {
    return this.enqueue(async () => {
      const data = await this.read();
      data.candidates[identifier] = cache;
      await atomicWriteFile(this.path, `${JSON.stringify(data, null, 2)}\n`);
    });
  }

  async getDiscovery(): Promise<LearnDiscoveryCache | undefined> {
    const data = await this.read();
    return data.discovery;
  }

  setDiscovery(cache: LearnDiscoveryCache): Promise<void> {
    return this.enqueue(async () => {
      const data = await this.read();
      data.discovery = cache;
      await atomicWriteFile(this.path, `${JSON.stringify(data, null, 2)}\n`);
    });
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this.writes.then(fn, fn);
    this.writes = next.catch(() => {});
    return next;
  }

  private async read(): Promise<PersistedLearnState> {
    const empty: PersistedLearnState = { keys: {}, candidates: {} };
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return empty;
      }
      const record = parsed as Record<string, unknown>;
      const keysSource =
        record.keys !== undefined &&
        typeof record.keys === "object" &&
        record.keys !== null &&
        !Array.isArray(record.keys)
          ? (record.keys as Record<string, unknown>)
          : record;
      for (const [k, v] of Object.entries(keysSource)) {
        if (isValidEntry(v)) empty.keys[k] = v;
      }
      if (
        record.candidates !== undefined &&
        typeof record.candidates === "object" &&
        record.candidates !== null &&
        !Array.isArray(record.candidates)
      ) {
        for (const [id, v] of Object.entries(record.candidates as Record<string, unknown>)) {
          if (isValidCandidateCache(v)) empty.candidates[id] = v;
        }
      }
      if (isValidDiscoveryCache(record.discovery)) {
        empty.discovery = record.discovery;
      }
    } catch {
      // missing or malformed: start empty
    }
    return empty;
  }
}

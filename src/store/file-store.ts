import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { FileLock } from "../lock/file-lock.js";
import { atomicWriteFile } from "./atomic-write.js";
import {
  type EventSink,
  type RunEvent,
  type RunRow,
  applyEvent,
  emptyRow,
  foldRun,
} from "./events.js";
import { type RetentionPolicy, type RunFilter, type RunStore, isArtifactHash } from "./port.js";

// Re-exported so the many existing importers of these from here keep working;
// they are defined next to the port they belong to.
export type { RetentionPolicy, RunFilter } from "./port.js";

/** Summary of rows, events, and artifacts pruned (or eligible to be pruned on dry-run). */
export interface StorePruneReport {
  dryRun: boolean;
  runsPruned: number;
  eventsPruned: number;
  artifactsPruned: number;
  artifactBytesFreed: number;
}

/**
 * The local-by-default run store (research Appendix C). `events.ndjson` is the
 * append-only source of truth; each run's row (`runs/<id>.json`) is the fold
 * over its events, updated on every append; artifacts are content-addressed
 * blobs under `artifacts/<sha256>`. Rows are rebuildable from the events, so a
 * lost row is a re-fold, not an incident. Retention is tuned per tier.
 *
 * A derived SQLite index for O(1) history queries is a drop-in optimization over
 * this same event log (Appendix C) and is deferred to a later phase.
 */
export class FileStore implements RunStore {
  /** The store's root directory: this repo's state dir, outside any checkout. */
  readonly dir: string;
  private readonly eventsPath: string;
  private readonly eventsLockPath: string;
  private readonly runsDir: string;
  private readonly artifactsDir: string;
  private readonly runLocks = new Map<string, Promise<void>>();
  private eventsQueue: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.dir = dir;
    this.eventsPath = join(dir, "events.ndjson");
    this.eventsLockPath = join(dir, ".events-lock");
    this.runsDir = join(dir, "runs");
    this.artifactsDir = join(dir, "artifacts");
  }

  emit(event: RunEvent): Promise<void> {
    return this.append(event);
  }

  /** Append an event and fold it into the run's row, serialized per runId. */
  append(event: RunEvent): Promise<void> {
    const prev = this.runLocks.get(event.runId) ?? Promise.resolve();
    const next = prev.then(
      () => this.appendSerialized(event),
      () => this.appendSerialized(event),
    );
    const settled = next.catch(() => {});
    this.runLocks.set(event.runId, settled);
    void settled.finally(() => {
      if (this.runLocks.get(event.runId) === settled) {
        this.runLocks.delete(event.runId);
      }
    });
    return next;
  }

  private async appendSerialized(event: RunEvent): Promise<void> {
    await mkdir(this.runsDir, { recursive: true });
    // Read the existing row before appending to events.ndjson so that if the
    // row file is corrupt and getRun() rebuilds it from events.ndjson, the new
    // event is not applied twice.
    const current = (await this.getRun(event.runId)) ?? emptyRow(event.runId);
    await this.withEventsLock(async () => {
      await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
    });
    await atomicWriteFile(
      this.rowPath(event.runId),
      `${JSON.stringify(applyEvent(current, event))}\n`,
    );
  }

  async getRun(runId: string): Promise<RunRow | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.rowPath(runId), "utf8");
    } catch {
      return undefined;
    }
    try {
      return JSON.parse(raw) as RunRow;
    } catch (error) {
      if (error instanceof SyntaxError) {
        const events = await this.getEvents(runId);
        return events.length > 0 ? foldRun(runId, events) : undefined;
      }
      return undefined;
    }
  }

  /** Rows matching the filter, newest first. */
  async listRuns(filter: RunFilter = {}): Promise<RunRow[]> {
    let names: string[];
    try {
      names = await readdir(this.runsDir);
    } catch {
      return [];
    }
    const rows: RunRow[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        rows.push(JSON.parse(await readFile(join(this.runsDir, name), "utf8")) as RunRow);
      } catch {
        // skip an unreadable row
      }
    }
    const filtered = rows.filter(
      (row) =>
        (filter.state === undefined || row.state === filter.state) &&
        (filter.since === undefined || (row.startedAt ?? 0) >= filter.since),
    );
    filtered.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    return filtered;
  }

  /** The events for one run, in order (read from the source-of-truth log). */
  async getEvents(runId: string): Promise<RunEvent[]> {
    let raw: string;
    try {
      raw = await readFile(this.eventsPath, "utf8");
    } catch {
      return [];
    }
    const events: RunEvent[] = [];
    for (const line of raw.split("\n")) {
      if (line.length === 0) continue;
      try {
        const event = JSON.parse(line) as RunEvent;
        if (event.runId === runId) events.push(event);
      } catch {
        // skip a corrupt line
      }
    }
    return events;
  }

  /** Store a blob by content hash and return the sha256 hex id. */
  async putArtifact(content: string | Buffer): Promise<string> {
    const buffer = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const hash = createHash("sha256").update(buffer).digest("hex");
    await atomicWriteFile(join(this.artifactsDir, hash), buffer);
    return hash;
  }

  async getArtifact(hash: string): Promise<Buffer | undefined> {
    // Before the join, not after. `hash` reaches here straight off a URL on
    // both servers, and `join` resolves `..` happily, so an unchecked value is
    // a read of any file this process can open. Nothing `putArtifact` returned
    // is rejected by this, so a real lookup is unaffected.
    if (!isArtifactHash(hash)) return undefined;
    try {
      return await readFile(join(this.artifactsDir, hash));
    } catch {
      return undefined;
    }
  }

  /** Apply retention: drop old rows, old events, and old/oversized artifacts. */
  async prune(policy: RetentionPolicy, now: number): Promise<void> {
    await this.pruneWithReport(policy, now);
  }

  /**
   * Apply (or preview with `dryRun: true`) retention across run rows, events,
   * and artifacts, returning counts of pruned items and freed bytes.
   */
  async pruneWithReport(
    policy: RetentionPolicy,
    now: number,
    options: { dryRun?: boolean } = {},
  ): Promise<StorePruneReport> {
    const dryRun = options.dryRun === true;
    const survivingRows: RunRow[] = [];
    const rows = await this.listRuns();
    const rowCutoff = policy.retainRunsMs === undefined ? undefined : now - policy.retainRunsMs;
    let runsPruned = 0;
    for (const row of rows) {
      // Base row retention on last activity (`finishedAt`, which tracks the
      // latest event) so an active PR updated recently is not pruned just
      // because its initial claim is older than the retention window.
      const lastActivity = row.finishedAt ?? row.startedAt ?? 0;
      if (rowCutoff !== undefined && lastActivity < rowCutoff) {
        runsPruned += 1;
        if (!dryRun) {
          await rm(this.rowPath(row.runId), { force: true });
        }
      } else {
        survivingRows.push(row);
      }
    }
    const referencedArtifacts = new Set<string>();
    for (const row of survivingRows) {
      for (const ref of row.artifacts) {
        referencedArtifacts.add(ref.hash);
      }
    }
    const eventsPruned =
      policy.retainEventsMs !== undefined
        ? await this.pruneEvents(now - policy.retainEventsMs, dryRun)
        : 0;
    const artifactStats = await this.pruneArtifacts(policy, now, referencedArtifacts, dryRun);
    return {
      dryRun,
      runsPruned,
      eventsPruned,
      artifactsPruned: artifactStats.count,
      artifactBytesFreed: artifactStats.bytes,
    };
  }

  private async pruneEvents(cutoff: number, dryRun = false): Promise<number> {
    const inspect = async (): Promise<number> => {
      let raw: string;
      try {
        raw = await readFile(this.eventsPath, "utf8");
      } catch {
        return 0;
      }
      const nonEmptyLines = raw.split("\n").filter((line) => line.length > 0);
      const keptLines = nonEmptyLines.filter((line) => {
        try {
          return (JSON.parse(line) as RunEvent).ts >= cutoff;
        } catch {
          return false;
        }
      });
      const dropped = nonEmptyLines.length - keptLines.length;
      if (dropped === 0 || dryRun) return dropped;
      await atomicWriteFile(
        this.eventsPath,
        keptLines.length > 0 ? `${keptLines.join("\n")}\n` : "",
      );
      return dropped;
    };
    if (dryRun) return inspect();
    return this.withEventsLock(inspect);
  }

  /**
   * Serialize mutations to `events.ndjson` both in-process and across
   * processes so `pruneEvents()` cannot overwrite events appended concurrently
   * by another process (such as `dashboard`, `respond`, or `release`).
   */
  private withEventsLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const lock = new FileLock(this.eventsLockPath, 10_000);
      const deadline = Date.now() + 5_000;
      while (!(await lock.acquire())) {
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for events lock at ${this.eventsLockPath}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10 + Math.floor(Math.random() * 15)));
      }
      try {
        return await fn();
      } finally {
        await lock.release();
      }
    };
    const next = this.eventsQueue.then(run, run);
    this.eventsQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async pruneArtifacts(
    policy: RetentionPolicy,
    now: number,
    referenced: ReadonlySet<string>,
    dryRun = false,
  ): Promise<{ count: number; bytes: number }> {
    let names: string[];
    try {
      names = await readdir(this.artifactsDir);
    } catch {
      return { count: 0, bytes: 0 };
    }
    const entries: { hash: string; mtimeMs: number; size: number }[] = [];
    for (const hash of names) {
      try {
        const info = await stat(join(this.artifactsDir, hash));
        entries.push({ hash, mtimeMs: info.mtimeMs, size: info.size });
      } catch {
        // skip
      }
    }

    let count = 0;
    let bytes = 0;
    let survivors = entries;
    if (policy.retainArtifactsMs !== undefined) {
      const cutoff = now - policy.retainArtifactsMs;
      survivors = [];
      for (const entry of entries) {
        if (entry.mtimeMs < cutoff && !referenced.has(entry.hash)) {
          count += 1;
          bytes += entry.size;
          if (!dryRun) {
            await rm(join(this.artifactsDir, entry.hash), { force: true });
          }
        } else {
          survivors.push(entry);
        }
      }
    }

    if (policy.maxArtifactBytes !== undefined) {
      survivors.sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first
      let total = survivors.reduce((sum, e) => sum + e.size, 0);
      for (const entry of survivors) {
        if (total <= policy.maxArtifactBytes) break;
        if (referenced.has(entry.hash)) continue;
        count += 1;
        bytes += entry.size;
        if (!dryRun) {
          await rm(join(this.artifactsDir, entry.hash), { force: true });
        }
        total -= entry.size;
      }
    }
    return { count, bytes };
  }

  private rowPath(runId: string): string {
    return join(this.runsDir, `${encodeURIComponent(runId)}.json`);
  }
}

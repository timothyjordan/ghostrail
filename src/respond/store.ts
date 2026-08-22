import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Per-PR watermark: the timestamp of the newest comment already handled. */
export interface WatermarkStore {
  get(prNumber: number): Promise<string | undefined>;
  set(prNumber: number, iso: string): Promise<void>;
}

/** An in-memory watermark store, for tests and ephemeral runs. */
export class MemoryWatermarkStore implements WatermarkStore {
  private readonly marks = new Map<number, string>();

  get(prNumber: number): Promise<string | undefined> {
    return Promise.resolve(this.marks.get(prNumber));
  }

  set(prNumber: number, iso: string): Promise<void> {
    this.marks.set(prNumber, iso);
    return Promise.resolve();
  }
}

/**
 * A JSON-file watermark store keyed by PR number. Reads are tolerant of a
 * missing or malformed file (treated as empty); each write persists the whole
 * map. Suitable for the local-by-default run; a shared store arrives with the
 * persistent run store in a later phase.
 */
export class FileWatermarkStore implements WatermarkStore {
  private readonly path: string;
  /**
   * Writes run one at a time, chained onto this.
   *
   * A write is read-modify-write over the whole map, so two overlapping ones
   * both read the old file and the second overwrites the first: PR A's
   * watermark is silently lost and its comments are handled again on the next
   * pass. Sequential callers never saw it; a concurrent respond pass would hit
   * it immediately. Chaining is enough because the callers that race share one
   * store instance in one process.
   */
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async get(prNumber: number): Promise<string | undefined> {
    const marks = await this.read();
    return marks[String(prNumber)];
  }

  set(prNumber: number, iso: string): Promise<void> {
    // Chained off the previous write's settlement, not its success, so one
    // failed write does not wedge every later one.
    const next = this.writes.then(
      () => this.write(prNumber, iso),
      () => this.write(prNumber, iso),
    );
    // The chain itself must never reject, or an unhandled rejection escapes and
    // the next `.then` inherits a rejected root. The caller still sees the real
    // error through `next`.
    this.writes = next.catch(() => {});
    return next;
  }

  private async write(prNumber: number, iso: string): Promise<void> {
    const marks = await this.read();
    marks[String(prNumber)] = iso;
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(marks, null, 2)}\n`, "utf8");
  }

  private async read(): Promise<Record<string, string>> {
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      // missing or malformed: start empty
    }
    return {};
  }
}

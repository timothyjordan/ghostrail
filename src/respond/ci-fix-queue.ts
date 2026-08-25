import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * A queue of PR numbers a human asked the next respond tick to attempt a CI
 * fix for. See `specs/ci-failure-status-and-fix.spec.md`.
 */
export interface CiFixQueueStore {
  has(prNumber: number): Promise<boolean>;
  add(prNumber: number): Promise<void>;
  remove(prNumber: number): Promise<void>;
  /** Every queued PR number, so a tick can drop entries for PRs no longer open. */
  list(): Promise<number[]>;
}

/** An in-memory CI-fix queue, for tests and ephemeral runs. */
export class MemoryCiFixQueueStore implements CiFixQueueStore {
  private readonly queued = new Set<number>();

  has(prNumber: number): Promise<boolean> {
    return Promise.resolve(this.queued.has(prNumber));
  }

  add(prNumber: number): Promise<void> {
    this.queued.add(prNumber);
    return Promise.resolve();
  }

  remove(prNumber: number): Promise<void> {
    this.queued.delete(prNumber);
    return Promise.resolve();
  }

  list(): Promise<number[]> {
    return Promise.resolve([...this.queued]);
  }
}

/**
 * A JSON-file CI-fix queue, one PR number per entry.
 *
 * Same shape as `FileWatermarkStore`: reads are tolerant of a missing or
 * malformed file (treated as empty), and writes are chained onto each other so
 * two overlapping calls in one process never lose one to a stale
 * read-modify-write.
 */
export class FileCiFixQueueStore implements CiFixQueueStore {
  private readonly path: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async has(prNumber: number): Promise<boolean> {
    const queued = await this.read();
    return queued.includes(prNumber);
  }

  add(prNumber: number): Promise<void> {
    return this.mutate((queued) => (queued.includes(prNumber) ? queued : [...queued, prNumber]));
  }

  remove(prNumber: number): Promise<void> {
    return this.mutate((queued) => queued.filter((n) => n !== prNumber));
  }

  list(): Promise<number[]> {
    return this.read();
  }

  private mutate(fn: (queued: number[]) => number[]): Promise<void> {
    // Chained off the previous write's settlement, not its success, so one
    // failed write does not wedge every later one; the caller still sees the
    // real error through `next`.
    const next = this.writes.then(
      () => this.write(fn),
      () => this.write(fn),
    );
    this.writes = next.catch(() => {});
    return next;
  }

  private async write(fn: (queued: number[]) => number[]): Promise<void> {
    const queued = fn(await this.read());
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(queued, null, 2)}\n`, "utf8");
  }

  private async read(): Promise<number[]> {
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((n): n is number => typeof n === "number");
    } catch {
      // missing or malformed: start empty
    }
    return [];
  }
}

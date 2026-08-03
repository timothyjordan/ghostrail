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

  constructor(path: string) {
    this.path = path;
  }

  async get(prNumber: number): Promise<string | undefined> {
    const marks = await this.read();
    return marks[String(prNumber)];
  }

  async set(prNumber: number, iso: string): Promise<void> {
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

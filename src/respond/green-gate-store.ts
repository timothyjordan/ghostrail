import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Per-PR state persisted by the green-gate loop. */
export interface GreenGatePrState {
  fixAttempts: number;
  lastPushAt: string;
  notifiedGreen: boolean;
  notifiedEscalated: boolean;
}

export interface GreenGateStore {
  get(prNumber: number): Promise<GreenGatePrState | undefined>;
  set(prNumber: number, state: GreenGatePrState): Promise<void>;
  delete(prNumber: number): Promise<void>;
}

/** In-memory green-gate store for tests and ephemeral runs. */
export class MemoryGreenGateStore implements GreenGateStore {
  private readonly entries = new Map<number, GreenGatePrState>();

  get(prNumber: number): Promise<GreenGatePrState | undefined> {
    const existing = this.entries.get(prNumber);
    return Promise.resolve(existing === undefined ? undefined : { ...existing });
  }

  set(prNumber: number, state: GreenGatePrState): Promise<void> {
    this.entries.set(prNumber, { ...state });
    return Promise.resolve();
  }

  delete(prNumber: number): Promise<void> {
    this.entries.delete(prNumber);
    return Promise.resolve();
  }
}

function isValidState(value: unknown): value is GreenGatePrState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.fixAttempts === "number" &&
    typeof record.lastPushAt === "string" &&
    typeof record.notifiedGreen === "boolean" &&
    typeof record.notifiedEscalated === "boolean"
  );
}

/**
 * JSON-file persistence for per-PR green-gate state.
 *
 * Uses the same chained-write pattern as `FileCiFixQueueStore`: reads tolerate
 * a missing or malformed file, and overlapping writes in one process are
 * serialized so no update is lost.
 */
export class FileGreenGateStore implements GreenGateStore {
  private readonly path: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async get(prNumber: number): Promise<GreenGatePrState | undefined> {
    const map = await this.read();
    return map[String(prNumber)];
  }

  set(prNumber: number, state: GreenGatePrState): Promise<void> {
    return this.mutate((map) => ({ ...map, [String(prNumber)]: { ...state } }));
  }

  delete(prNumber: number): Promise<void> {
    return this.mutate((map) => {
      const next = { ...map };
      delete next[String(prNumber)];
      return next;
    });
  }

  private mutate(
    fn: (map: Record<string, GreenGatePrState>) => Record<string, GreenGatePrState>,
  ): Promise<void> {
    const next = this.writes.then(
      () => this.write(fn),
      () => this.write(fn),
    );
    this.writes = next.catch(() => {});
    return next;
  }

  private async write(
    fn: (map: Record<string, GreenGatePrState>) => Record<string, GreenGatePrState>,
  ): Promise<void> {
    const updated = fn(await this.read());
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  }

  private async read(): Promise<Record<string, GreenGatePrState>> {
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      const out: Record<string, GreenGatePrState> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (isValidState(value)) out[key] = value;
      }
      return out;
    } catch {
      return {};
    }
  }
}

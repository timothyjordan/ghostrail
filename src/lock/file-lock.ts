import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Lock } from "../loop/ports.js";

/**
 * A single-holder lock backed by an atomic `mkdir` (the `flock` analog), so only
 * one tick runs at a time even across processes. A lock older than `staleMs`
 * (e.g. from a crashed run) is considered abandoned and reclaimed once.
 */
export class FileLock implements Lock {
  private readonly dir: string;
  private readonly staleMs: number;

  constructor(dir: string, staleMs = 2 * 3_600_000) {
    this.dir = dir;
    this.staleMs = staleMs;
  }

  async acquire(): Promise<boolean> {
    if (await this.tryMkdir()) return true;
    if (await this.isStale()) {
      await rm(this.dir, { recursive: true, force: true });
      return this.tryMkdir();
    }
    return false;
  }

  async release(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }

  private async tryMkdir(): Promise<boolean> {
    try {
      await mkdir(dirname(this.dir), { recursive: true });
      await mkdir(this.dir);
      await writeFile(join(this.dir, "owner"), `${process.pid}\n`, "utf8");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  private async isStale(): Promise<boolean> {
    try {
      const info = await stat(this.dir);
      return Date.now() - info.mtimeMs > this.staleMs;
    } catch {
      return false;
    }
  }
}

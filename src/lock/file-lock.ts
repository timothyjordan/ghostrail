import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Lock } from "../loop/ports.js";

/** Stale TTL for the short-lived reclaim guard directory. */
const RECLAIM_GUARD_STALE_MS = 10_000;

/**
 * A single-holder lock backed by an atomic `mkdir` (the `flock` analog), so only
 * one tick runs at a time even across processes. A lock older than `staleMs`
 * (e.g. from a crashed run) is considered abandoned and reclaimed once under a
 * short-lived reclaim guard directory. Each acquisition writes a unique owner
 * token so a stale holder can never release a lock reclaimed by another
 * contender.
 */
export class FileLock implements Lock {
  private readonly dir: string;
  private readonly staleMs: number;
  private token: string | undefined;

  constructor(dir: string, staleMs = 2 * 3_600_000) {
    this.dir = dir;
    this.staleMs = staleMs;
  }

  async acquire(): Promise<boolean> {
    if (await this.tryMkdir()) return true;
    if (!(await this.isStale(this.dir, this.staleMs))) return false;
    return this.reclaimStale();
  }

  async release(): Promise<void> {
    if (this.token === undefined) return;
    const expected = this.token;
    this.token = undefined;
    let owner: string;
    try {
      owner = (await readFile(join(this.dir, "owner"), "utf8")).trim();
    } catch {
      return;
    }
    if (owner !== expected) return;
    await rm(this.dir, { recursive: true, force: true });
  }

  private async tryMkdir(): Promise<boolean> {
    try {
      await mkdir(dirname(this.dir), { recursive: true });
      await mkdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    const token = `${process.pid}:${randomUUID()}`;
    try {
      await writeFile(join(this.dir, "owner"), `${token}\n`, "utf8");
    } catch (error) {
      await rm(this.dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    this.token = token;
    return true;
  }

  /**
   * Reclaim a stale lock under a short-lived guard directory so at most one
   * contender can check and remove the stale directory at a time, never
   * displacing a fresh lock created by another contender.
   */
  private async reclaimStale(): Promise<boolean> {
    const guardDir = `${this.dir}.reclaim`;
    if (!(await this.tryAcquireGuard(guardDir))) return false;
    try {
      // Re-verify staleness under the reclaim guard before removing this.dir.
      if (!(await this.isStale(this.dir, this.staleMs))) return false;
      await rm(this.dir, { recursive: true, force: true });
      return await this.tryMkdir();
    } finally {
      await rm(guardDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async tryAcquireGuard(guardDir: string): Promise<boolean> {
    try {
      await mkdir(guardDir);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // Clear an abandoned guard directory from a crashed reclaimer once.
      if (await this.isStale(guardDir, RECLAIM_GUARD_STALE_MS)) {
        await rm(guardDir, { recursive: true, force: true }).catch(() => {});
        try {
          await mkdir(guardDir);
          return true;
        } catch (retryError) {
          if ((retryError as NodeJS.ErrnoException).code === "EEXIST") return false;
          throw retryError;
        }
      }
      return false;
    }
  }

  private async isStale(targetDir: string, staleMs: number): Promise<boolean> {
    try {
      const info = await stat(targetDir);
      return Date.now() - info.mtimeMs > staleMs;
    } catch {
      return false;
    }
  }
}

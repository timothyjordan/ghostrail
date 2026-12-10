import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Lock } from "../loop/ports.js";

/**
 * A single-holder lock backed by an atomic `mkdir` (the `flock` analog), so only
 * one tick runs at a time even across processes. A lock older than `staleMs`
 * (e.g. from a crashed run) is considered abandoned and reclaimed once via an
 * atomic rename. Each acquisition writes a unique owner token so a stale
 * holder can never release a lock reclaimed by another contender.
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
    const stale = await this.readStaleSnapshot();
    if (stale !== undefined) {
      const staleDir = `${this.dir}.stale-${randomUUID()}`;
      try {
        await rename(this.dir, staleDir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
      // Verify the renamed directory is the exact stale lock we observed so a
      // slower contender cannot displace a fresh lock created by a faster one.
      if (!(await this.matchesStaleSnapshot(staleDir, stale))) {
        await rename(staleDir, this.dir).catch(() => {});
        return false;
      }
      await rm(staleDir, { recursive: true, force: true });
      return this.tryMkdir();
    }
    return false;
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

  private async readOwner(dir: string): Promise<string | undefined> {
    try {
      const raw = (await readFile(join(dir, "owner"), "utf8")).trim();
      return raw.length > 0 ? raw : undefined;
    } catch {
      return undefined;
    }
  }

  private async readStaleSnapshot(): Promise<{ owner?: string; mtimeMs: number } | undefined> {
    try {
      const info = await stat(this.dir);
      if (Date.now() - info.mtimeMs <= this.staleMs) return undefined;
      const owner = await this.readOwner(this.dir);
      return owner === undefined ? { mtimeMs: info.mtimeMs } : { owner, mtimeMs: info.mtimeMs };
    } catch {
      return undefined;
    }
  }

  private async matchesStaleSnapshot(
    dir: string,
    stale: { owner?: string; mtimeMs: number },
  ): Promise<boolean> {
    try {
      const owner = await this.readOwner(dir);
      if (stale.owner !== undefined) {
        return owner === stale.owner;
      }
      if (owner !== undefined) return false;
      const info = await stat(dir);
      return info.mtimeMs === stale.mtimeMs;
    } catch {
      return false;
    }
  }
}

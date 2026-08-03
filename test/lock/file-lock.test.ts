import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileLock } from "../../src/lock/file-lock.js";

describe("FileLock", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-lock-"));
    lockPath = join(dir, "nested", "lock");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is exclusive: a second holder cannot acquire until release", async () => {
    const a = new FileLock(lockPath);
    const b = new FileLock(lockPath);
    expect(await a.acquire()).toBe(true);
    expect(await b.acquire()).toBe(false);
    await a.release();
    expect(await b.acquire()).toBe(true);
    await b.release();
  });

  it("reclaims a stale lock", async () => {
    const a = new FileLock(lockPath);
    expect(await a.acquire()).toBe(true);
    // staleMs -1 makes any existing lock count as abandoned.
    const b = new FileLock(lockPath, -1);
    expect(await b.acquire()).toBe(true);
    await b.release();
  });

  it("release is safe when the lock is not held", async () => {
    const lock = new FileLock(lockPath);
    await expect(lock.release()).resolves.toBeUndefined();
  });
});

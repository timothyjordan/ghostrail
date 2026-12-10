import { mkdtemp, readFile, rm } from "node:fs/promises";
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

  it("writes a unique pid:uuid owner token and never lets a stale holder release a reclaimed lock", async () => {
    const a = new FileLock(lockPath);
    expect(await a.acquire()).toBe(true);
    const tokenA = (await readFile(join(lockPath, "owner"), "utf8")).trim();
    expect(tokenA).toMatch(/^\d+:[0-9a-f-]{36}$/);

    // b reclaims a's stale lock via atomic rename
    const b = new FileLock(lockPath, -1);
    expect(await b.acquire()).toBe(true);
    const tokenB = (await readFile(join(lockPath, "owner"), "utf8")).trim();
    expect(tokenB).not.toBe(tokenA);

    // a releasing now must NOT remove b's lock
    await a.release();
    const c = new FileLock(lockPath);
    expect(await c.acquire()).toBe(false);

    // b can still release its own lock
    await b.release();
    expect(await c.acquire()).toBe(true);
    await c.release();
  });

  it("allows only one contender to win a concurrent stale lock reclaim", async () => {
    const original = new FileLock(lockPath);
    expect(await original.acquire()).toBe(true);

    const contenders = Array.from({ length: 8 }, () => new FileLock(lockPath, -1));
    const results = await Promise.all(contenders.map((lock) => lock.acquire()));
    expect(results.filter(Boolean)).toHaveLength(1);

    const winner = contenders[results.indexOf(true)];
    await winner?.release();
  });

  it("does not remove another holder's lock when release is called without acquiring", async () => {
    const holder = new FileLock(lockPath);
    const bystander = new FileLock(lockPath);
    expect(await holder.acquire()).toBe(true);
    await bystander.release();
    expect(await bystander.acquire()).toBe(false);
    await holder.release();
  });
});

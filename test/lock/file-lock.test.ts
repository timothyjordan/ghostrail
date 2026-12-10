import { mkdir, mkdtemp, readFile, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

  it("restores a fresh lock if a slower contender renames it after stale check", async () => {
    const original = new FileLock(lockPath, 1000);
    expect(await original.acquire()).toBe(true);
    // Age the original lock past staleMs.
    const oldTime = new Date(Date.now() - 10_000);
    await utimes(lockPath, oldTime, oldTime);

    // Run 6 concurrent contenders with the same staleMs: only one wins and its
    // fresh lock remains intact until it releases.
    const contenders = Array.from({ length: 6 }, () => new FileLock(lockPath, 1000));
    const results = await Promise.all(contenders.map((lock) => lock.acquire()));
    expect(results.filter(Boolean)).toHaveLength(1);

    const winner = contenders[results.indexOf(true)];
    const probe = new FileLock(lockPath, 1000);
    expect(await probe.acquire()).toBe(false);
    const siblings = await readdir(dirname(lockPath));
    expect(siblings.filter((name) => name.endsWith(".reclaim"))).toEqual([]);
    await winner?.release();
    expect(await probe.acquire()).toBe(true);
    await probe.release();
  });

  it("clears an abandoned reclaim guard directory before reclaiming a stale lock", async () => {
    const original = new FileLock(lockPath, 1000);
    expect(await original.acquire()).toBe(true);
    const oldTime = new Date(Date.now() - 20_000);
    await utimes(lockPath, oldTime, oldTime);

    const guardDir = `${lockPath}.reclaim`;
    await mkdir(guardDir);
    await utimes(guardDir, oldTime, oldTime);

    const contender = new FileLock(lockPath, 1000);
    expect(await contender.acquire()).toBe(true);
    await contender.release();
  });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileCiFixQueueStore, MemoryCiFixQueueStore } from "../../src/respond/index.js";

describe("MemoryCiFixQueueStore", () => {
  it("reports has() false until add(), then true, then false after remove()", async () => {
    const store = new MemoryCiFixQueueStore();
    expect(await store.has(7)).toBe(false);
    await store.add(7);
    expect(await store.has(7)).toBe(true);
    await store.remove(7);
    expect(await store.has(7)).toBe(false);
  });

  it("lists every queued PR number", async () => {
    const store = new MemoryCiFixQueueStore();
    await store.add(7);
    await store.add(9);
    expect(await store.list()).toEqual(expect.arrayContaining([7, 9]));
    expect(await store.list()).toHaveLength(2);
  });

  it("add() is idempotent", async () => {
    const store = new MemoryCiFixQueueStore();
    await store.add(7);
    await store.add(7);
    expect(await store.list()).toEqual([7]);
  });
});

describe("FileCiFixQueueStore", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-cifix-"));
    path = join(dir, "nested", "ci-fix-queue.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("persists queued PR numbers across instances", async () => {
    const store = new FileCiFixQueueStore(path);
    expect(await store.has(7)).toBe(false);
    await store.add(7);
    await store.add(8);

    const reopened = new FileCiFixQueueStore(path);
    expect(await reopened.has(7)).toBe(true);
    expect(await reopened.has(8)).toBe(true);
    expect(await reopened.has(9)).toBe(false);
    expect(await reopened.list()).toEqual(expect.arrayContaining([7, 8]));
  });

  it("removes a queued number and leaves the rest", async () => {
    const store = new FileCiFixQueueStore(path);
    await store.add(7);
    await store.add(8);
    await store.remove(7);
    expect(await store.has(7)).toBe(false);
    expect(await store.has(8)).toBe(true);
  });

  it("treats a malformed file as empty", async () => {
    const badPath = join(dir, "bad.json");
    await writeFile(badPath, "not json {");
    const bad = new FileCiFixQueueStore(badPath);
    expect(await bad.has(1)).toBe(false);
    await bad.add(1);
    expect(await bad.has(1)).toBe(true);
  });

  it("chains overlapping writes rather than losing one to a stale read", async () => {
    const store = new FileCiFixQueueStore(path);
    await Promise.all([store.add(1), store.add(2), store.add(3)]);
    const reopened = new FileCiFixQueueStore(path);
    expect(await reopened.list()).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(await reopened.list()).toHaveLength(3);
  });
});

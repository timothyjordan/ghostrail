import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileWatermarkStore, MemoryWatermarkStore } from "../../src/respond/index.js";

describe("MemoryWatermarkStore", () => {
  it("returns undefined before a set, then the last value", async () => {
    const store = new MemoryWatermarkStore();
    expect(await store.get(1)).toBeUndefined();
    await store.set(1, "2026-01-01T00:00:00Z");
    expect(await store.get(1)).toBe("2026-01-01T00:00:00Z");
    await store.set(1, "2026-02-01T00:00:00Z");
    expect(await store.get(1)).toBe("2026-02-01T00:00:00Z");
  });
});

describe("FileWatermarkStore", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-wm-"));
    path = join(dir, "nested", "watermarks.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("persists per-PR watermarks across instances", async () => {
    const store = new FileWatermarkStore(path);
    expect(await store.get(7)).toBeUndefined();
    await store.set(7, "2026-02-01T00:00:00Z");
    await store.set(8, "2026-03-01T00:00:00Z");

    const reopened = new FileWatermarkStore(path);
    expect(await reopened.get(7)).toBe("2026-02-01T00:00:00Z");
    expect(await reopened.get(8)).toBe("2026-03-01T00:00:00Z");
    expect(await reopened.get(9)).toBeUndefined();
  });

  it("treats a malformed file as empty", async () => {
    const badPath = join(dir, "bad.json");
    await writeFile(badPath, "not json {");
    const bad = new FileWatermarkStore(badPath);
    expect(await bad.get(1)).toBeUndefined();
    // and can still write over it
    await bad.set(1, "2026-01-01T00:00:00Z");
    expect(await bad.get(1)).toBe("2026-01-01T00:00:00Z");
  });
});

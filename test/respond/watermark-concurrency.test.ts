import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileWatermarkStore } from "../../src/respond/store.js";

/**
 * The race TJ-1572 introduced the risk of. A write is read-modify-write over
 * the whole map, so two overlapping ones both read the old file and the second
 * overwrites the first. Sequential callers never saw it; a concurrent respond
 * pass hits it on the first tick that handles two PRs at once, and the symptom
 * is a lost watermark, which means answering the same comments twice.
 */
describe("FileWatermarkStore under concurrent writes", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-watermark-"));
    path = join(dir, "watermarks.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps every watermark when many PRs are written at once", async () => {
    const store = new FileWatermarkStore(path);
    const prs = [1, 2, 3, 4, 5, 6, 7, 8];

    await Promise.all(prs.map((pr) => store.set(pr, `2026-08-22T00:00:0${pr}Z`)));

    for (const pr of prs) {
      expect(await store.get(pr), `watermark for PR ${pr}`).toBe(`2026-08-22T00:00:0${pr}Z`);
    }
  });

  it("keeps the last write when one PR is written repeatedly at once", async () => {
    const store = new FileWatermarkStore(path);

    // Same key, so ordering decides the winner rather than lost updates. Any of
    // these may land last; what must not happen is the key going missing.
    await Promise.all(
      ["2026-08-22T00:00:01Z", "2026-08-22T00:00:02Z", "2026-08-22T00:00:03Z"].map((iso) =>
        store.set(7, iso),
      ),
    );

    expect(await store.get(7)).toMatch(/^2026-08-22T00:00:0[123]Z$/);
  });

  it("a failed write does not wedge the writes that follow it", async () => {
    // A regular file standing where the store needs a directory, so `mkdir -p`
    // fails with ENOTDIR and this store's every write rejects. Pointing at a
    // merely absent parent would not do it: the store creates those.
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "not a directory", "utf8");
    const broken = new FileWatermarkStore(join(blocker, "w.json"));
    await expect(broken.set(1, "2026-08-22T00:00:01Z")).rejects.toThrow();

    const store = new FileWatermarkStore(path);
    await store.set(2, "2026-08-22T00:00:02Z");
    expect(await store.get(2)).toBe("2026-08-22T00:00:02Z");
  });
});

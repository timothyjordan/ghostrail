import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTickPath, readNextTickAt, writeNextTickAt } from "../../src/loop/next-tick.js";

describe("next-tick", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-next-tick-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is undefined when no file exists yet", async () => {
    expect(await readNextTickAt(dir)).toBeUndefined();
  });

  it("round-trips a written timestamp", async () => {
    await writeNextTickAt(dir, 1_700_000_000_000);
    expect(await readNextTickAt(dir)).toBe(1_700_000_000_000);

    await writeNextTickAt(dir, 1_800_000_000_000);
    expect(await readNextTickAt(dir)).toBe(1_800_000_000_000);
  });

  it("creates the directory if it does not exist yet", async () => {
    const nested = join(dir, "nested", "deeper");
    await writeNextTickAt(nested, 1_700_000_000_000);
    expect(await readNextTickAt(nested)).toBe(1_700_000_000_000);
  });

  it("is undefined for invalid JSON", async () => {
    await writeFile(nextTickPath(dir), "not json", "utf8");
    expect(await readNextTickAt(dir)).toBeUndefined();
  });

  it("is undefined when nextTickAt is not a number", async () => {
    await writeFile(nextTickPath(dir), JSON.stringify({ nextTickAt: "soon" }), "utf8");
    expect(await readNextTickAt(dir)).toBeUndefined();
  });

  it("is undefined when nextTickAt is null", async () => {
    await writeFile(nextTickPath(dir), JSON.stringify({ nextTickAt: null }), "utf8");
    expect(await readNextTickAt(dir)).toBeUndefined();
  });

  it("is undefined when the file holds an unrelated JSON value", async () => {
    await writeFile(nextTickPath(dir), JSON.stringify([1, 2, 3]), "utf8");
    expect(await readNextTickAt(dir)).toBeUndefined();
  });
});

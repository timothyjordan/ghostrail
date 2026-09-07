import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearTickStarted,
  markTickStarted,
  nextTickPath,
  readNextTickAt,
  readTickState,
  writeNextTickAt,
  writeTickState,
} from "../../src/loop/next-tick.js";

/**
 * Oracle source: specs/tbp/next-tick.spec.md (TJ-1683). Every assertion below
 * comes from that spec's prose, not from the module body.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tbp-next-tick-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A directory path that does not exist yet. */
function absentDir(name = "never-created"): string {
  return join(root, name);
}

/** Seed `<dir>/next-tick.json` with exact raw bytes. */
async function seedRaw(dir: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "next-tick.json"), text, "utf8");
}

/** Raw parsed contents of the file on disk, or undefined when absent. */
async function rawFile(dir: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(dir, "next-tick.json"), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Read via both entry points and assert the spec's agreement requirement:
 * `readNextTickAt` "must agree with `readTickState` in every case above".
 */
async function readAgreeing(dir: string) {
  const state = await readTickState(dir);
  const only = await readNextTickAt(dir);
  if (Object.hasOwn(state, "nextTickAt")) {
    expect(only).toBe(state.nextTickAt);
  } else {
    expect(only).toBeUndefined();
  }
  return state;
}

/** The spec's "empty record": no keys at all, not present-and-undefined. */
function expectEmptyRecord(state: object): void {
  expect(Object.keys(state)).toEqual([]);
  expect(Object.hasOwn(state, "nextTickAt")).toBe(false);
  expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
}

describe("nextTickPath", () => {
  it("names next-tick.json inside the given directory", () => {
    expect(nextTickPath(root)).toBe(join(root, "next-tick.json"));
  });
});

describe("readTickState / readNextTickAt: nothing to read", () => {
  it("returns an empty record for a directory that does not exist", async () => {
    const dir = absentDir();
    expectEmptyRecord(await readAgreeing(dir));
    await expect(readNextTickAt(dir)).resolves.toBeUndefined();
  });

  it("returns an empty record for an existing directory with no file", async () => {
    await mkdir(join(root, "empty-dir"), { recursive: true });
    expectEmptyRecord(await readAgreeing(join(root, "empty-dir")));
  });

  it("returns an empty record when the path is unreadable (a directory sits where the file should)", async () => {
    const dir = join(root, "blocked");
    await mkdir(join(dir, "next-tick.json"), { recursive: true });
    expectEmptyRecord(await readAgreeing(dir));
  });
});

describe("readTickState / readNextTickAt: text that is not JSON", () => {
  it("returns an empty record for arbitrary prose", async () => {
    const dir = join(root, "prose");
    await seedRaw(dir, "this is not json at all");
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for an empty file", async () => {
    const dir = join(root, "blank");
    await seedRaw(dir, "");
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for whitespace only", async () => {
    const dir = join(root, "whitespace");
    await seedRaw(dir, "   \n\t  ");
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for a truncated half-written object", async () => {
    const dir = join(root, "truncated");
    await seedRaw(dir, '{"nextTickAt": 1700000000000, "tickStar');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for a bare NaN token, which is not valid JSON", async () => {
    const dir = join(root, "nan-token");
    await seedRaw(dir, '{"nextTickAt": NaN, "tickStartedAt": NaN}');
    expectEmptyRecord(await readAgreeing(dir));
  });
});

describe("readTickState / readNextTickAt: JSON that is not an object", () => {
  it("returns an empty record for a bare number", async () => {
    const dir = join(root, "json-number");
    await seedRaw(dir, "1700000000000");
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for a bare string", async () => {
    const dir = join(root, "json-string");
    await seedRaw(dir, '"nextTickAt"');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for an array", async () => {
    const dir = join(root, "json-array");
    await seedRaw(dir, '[{"nextTickAt": 1700000000000}]');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for null without throwing", async () => {
    const dir = join(root, "json-null");
    await seedRaw(dir, "null");
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("returns an empty record for a bare boolean", async () => {
    const dir = join(root, "json-bool");
    await seedRaw(dir, "true");
    expectEmptyRecord(await readAgreeing(dir));
  });
});

describe("readTickState / readNextTickAt: field validation", () => {
  it("honours both fields when both are finite numbers", async () => {
    const dir = join(root, "both-good");
    await seedRaw(dir, '{"nextTickAt": 1700000000000, "tickStartedAt": 1699999999000}');
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
  });

  it("honours zero, which is finite even though it is falsy", async () => {
    const dir = join(root, "zero");
    await seedRaw(dir, '{"nextTickAt": 0, "tickStartedAt": 0}');
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 0, tickStartedAt: 0 });
    expect(await readNextTickAt(dir)).toBe(0);
  });

  it("honours negative and fractional finite numbers", async () => {
    const dir = join(root, "negative");
    await seedRaw(dir, '{"nextTickAt": -1, "tickStartedAt": 1700000000000.5}');
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: -1, tickStartedAt: 1700000000000.5 });
  });

  it("treats string fields as absent and omits the keys", async () => {
    const dir = join(root, "strings");
    await seedRaw(dir, '{"nextTickAt": "1700000000000", "tickStartedAt": "now"}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("treats boolean fields as absent and omits the keys", async () => {
    const dir = join(root, "booleans");
    await seedRaw(dir, '{"nextTickAt": true, "tickStartedAt": false}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("treats null fields as absent and omits the keys", async () => {
    const dir = join(root, "nulls");
    await seedRaw(dir, '{"nextTickAt": null, "tickStartedAt": null}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("treats Infinity (JSON 1e999) as absent", async () => {
    const dir = join(root, "infinity");
    await seedRaw(dir, '{"nextTickAt": 1e999, "tickStartedAt": 1e999}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("treats -Infinity (JSON -1e999) as absent", async () => {
    const dir = join(root, "neg-infinity");
    await seedRaw(dir, '{"nextTickAt": -1e999, "tickStartedAt": -1e999}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("treats object- and array-valued fields as absent", async () => {
    const dir = join(root, "nested-values");
    await seedRaw(dir, '{"nextTickAt": {"ms": 1700000000000}, "tickStartedAt": [1700000000000]}');
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("reads a good nextTickAt beside a junk tickStartedAt", async () => {
    const dir = join(root, "good-next");
    await seedRaw(dir, '{"nextTickAt": 1700000000000, "tickStartedAt": "soon"}');
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000 });
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
  });

  it("reads a good tickStartedAt beside a junk nextTickAt", async () => {
    const dir = join(root, "good-started");
    await seedRaw(dir, '{"nextTickAt": null, "tickStartedAt": 1699999999000}');
    const state = await readAgreeing(dir);
    expect(state).toEqual({ tickStartedAt: 1699999999000 });
    expect(Object.hasOwn(state, "nextTickAt")).toBe(false);
    expect(await readNextTickAt(dir)).toBeUndefined();
  });

  it("ignores extra unknown fields rather than surfacing them", async () => {
    const dir = join(root, "extras");
    await seedRaw(
      dir,
      '{"nextTickAt": 1700000000000, "pid": 4242, "lastError": "boom", "tickStartedAt": 1699999999000}',
    );
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
    expect(Object.keys(state).sort()).toEqual(["nextTickAt", "tickStartedAt"]);
  });

  it("omits an absent field rather than setting it to undefined", async () => {
    const dir = join(root, "only-next");
    await seedRaw(dir, '{"nextTickAt": 1700000000000}');
    const state = await readAgreeing(dir);
    expect("tickStartedAt" in state).toBe(false);
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
    expect(JSON.stringify({ ...state })).toBe('{"nextTickAt":1700000000000}');
  });

  it("returns an empty record with no keys for an empty JSON object", async () => {
    const dir = join(root, "empty-object");
    await seedRaw(dir, "{}");
    expectEmptyRecord(await readAgreeing(dir));
  });
});

describe("writeTickState", () => {
  it("creates the directory when it does not exist", async () => {
    const dir = join(absentDir("deep"), "nested", "state");
    await writeTickState(dir, { nextTickAt: 1700000000000 });
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000 });
  });

  it("replaces the file with exactly the given state", async () => {
    const dir = join(root, "replace");
    await writeTickState(dir, { nextTickAt: 111, tickStartedAt: 222 });
    await writeTickState(dir, { tickStartedAt: 333 });
    const state = await readAgreeing(dir);
    expect(state).toEqual({ tickStartedAt: 333 });
    expect(Object.hasOwn(state, "nextTickAt")).toBe(false);
  });

  it("round trips the same numbers it was given", async () => {
    const dir = join(root, "round-trip");
    await writeTickState(dir, { nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
  });

  it("writing an empty state leaves a reader seeing an empty record", async () => {
    const dir = join(root, "write-empty");
    await writeTickState(dir, {});
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("overwrites junk already on disk", async () => {
    const dir = join(root, "over-junk");
    await seedRaw(dir, "not json");
    await writeTickState(dir, { nextTickAt: 5 });
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 5 });
  });
});

describe("writeNextTickAt", () => {
  it("creates the directory when it does not exist", async () => {
    const dir = join(absentDir("wnt"), "sub");
    await writeNextTickAt(dir, 1700000000000);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 1700000000000 });
  });

  it("leaves no tickStartedAt behind", async () => {
    const dir = join(root, "wnt-clears");
    await writeTickState(dir, { nextTickAt: 1, tickStartedAt: 1699999999000 });
    await writeNextTickAt(dir, 1700000000000);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000 });
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
    expect(await rawFile(dir)).not.toHaveProperty("tickStartedAt");
  });

  it("records zero as a real nextTickAt", async () => {
    const dir = join(root, "wnt-zero");
    await writeNextTickAt(dir, 0);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 0 });
    expect(await readNextTickAt(dir)).toBe(0);
  });
});

describe("markTickStarted", () => {
  it("works when the file does not exist yet, creating the directory", async () => {
    const dir = join(absentDir("mts"), "sub");
    await markTickStarted(dir, 1699999999000);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ tickStartedAt: 1699999999000 });
    expect(Object.hasOwn(state, "nextTickAt")).toBe(false);
  });

  it("preserves whatever nextTickAt was already in the file", async () => {
    const dir = join(root, "mts-preserve");
    await writeNextTickAt(dir, 1700000000000);
    await markTickStarted(dir, 1699999999000);
    expect(await readAgreeing(dir)).toEqual({
      nextTickAt: 1700000000000,
      tickStartedAt: 1699999999000,
    });
  });

  it("preserves a nextTickAt of zero", async () => {
    const dir = join(root, "mts-zero-next");
    await writeTickState(dir, { nextTickAt: 0 });
    await markTickStarted(dir, 1699999999000);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 0, tickStartedAt: 1699999999000 });
  });

  it("does not invent a nextTickAt when the existing one is junk", async () => {
    const dir = join(root, "mts-junk-next");
    await seedRaw(dir, '{"nextTickAt": "soon"}');
    await markTickStarted(dir, 1699999999000);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ tickStartedAt: 1699999999000 });
    expect(Object.hasOwn(state, "nextTickAt")).toBe(false);
  });

  it("recovers from an unparseable file without throwing", async () => {
    const dir = join(root, "mts-corrupt");
    await seedRaw(dir, "{{{ garbage");
    await markTickStarted(dir, 1699999999000);
    expect(await readAgreeing(dir)).toEqual({ tickStartedAt: 1699999999000 });
  });

  it("called twice with different timestamps, the second wins", async () => {
    const dir = join(root, "mts-twice");
    await writeNextTickAt(dir, 1700000000000);
    await markTickStarted(dir, 1699999999000);
    await markTickStarted(dir, 1699999999500);
    expect(await readAgreeing(dir)).toEqual({
      nextTickAt: 1700000000000,
      tickStartedAt: 1699999999500,
    });
  });

  it("records zero as a real tickStartedAt", async () => {
    const dir = join(root, "mts-zero");
    await markTickStarted(dir, 0);
    expect(await readAgreeing(dir)).toEqual({ tickStartedAt: 0 });
  });
});

describe("clearTickStarted", () => {
  it("does not throw when the directory does not exist and leaves an empty record", async () => {
    const dir = join(absentDir("cts"), "sub");
    await expect(clearTickStarted(dir)).resolves.not.toThrow();
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("does not throw on an existing directory with no file", async () => {
    const dir = join(root, "cts-nofile");
    await mkdir(dir, { recursive: true });
    await clearTickStarted(dir);
    expectEmptyRecord(await readAgreeing(dir));
  });

  it("on a file with no nextTickAt and no marker, invents nothing", async () => {
    const dir = join(root, "cts-empty-file");
    await writeTickState(dir, {});
    await clearTickStarted(dir);
    const state = await readAgreeing(dir);
    expectEmptyRecord(state);
    expect(JSON.stringify({ ...state })).toBe("{}");
  });

  it("removes the marker and preserves nextTickAt", async () => {
    const dir = join(root, "cts-preserve");
    await writeTickState(dir, { nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
    await clearTickStarted(dir);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000 });
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
    expect(await rawFile(dir)).not.toHaveProperty("tickStartedAt");
  });

  it("is idempotent when called twice", async () => {
    const dir = join(root, "cts-twice");
    await writeTickState(dir, { nextTickAt: 1700000000000, tickStartedAt: 1699999999000 });
    await clearTickStarted(dir);
    await clearTickStarted(dir);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 1700000000000 });
  });

  it("does not throw on an unparseable file and leaves an empty record", async () => {
    const dir = join(root, "cts-corrupt");
    await seedRaw(dir, "<<<not json>>>");
    await expect(clearTickStarted(dir)).resolves.not.toThrow();
    expectEmptyRecord(await readAgreeing(dir));
  });
});

describe("round trips the spec requires", () => {
  it("markTickStarted then writeNextTickAt: no marker remains", async () => {
    const dir = join(root, "rt-mark-then-write");
    await markTickStarted(dir, 1699999999000);
    await writeNextTickAt(dir, 1700000060000);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000060000 });
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
  });

  it("markTickStarted then clearTickStarted: marker gone, prior nextTickAt intact", async () => {
    const dir = join(root, "rt-mark-then-clear");
    await writeNextTickAt(dir, 1700000000000);
    await markTickStarted(dir, 1699999999000);
    await clearTickStarted(dir);
    const state = await readAgreeing(dir);
    expect(state).toEqual({ nextTickAt: 1700000000000 });
    expect(Object.hasOwn(state, "tickStartedAt")).toBe(false);
  });

  it("a full watch cycle keeps the two facts independent", async () => {
    const dir = join(root, "rt-cycle");
    await clearTickStarted(dir);
    await markTickStarted(dir, 1000);
    await writeNextTickAt(dir, 2000);
    await markTickStarted(dir, 2100);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 2000, tickStartedAt: 2100 });
    await writeNextTickAt(dir, 3000);
    expect(await readAgreeing(dir)).toEqual({ nextTickAt: 3000 });
  });
});

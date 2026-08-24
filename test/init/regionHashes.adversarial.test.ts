/**
 * Adversarial tests for `regionHashes`, written from
 * `.testbotpro/work2/requests/regionHashes.adversarial.json` (spec only).
 *
 * The oracle is the spec: "an object mapping each region's `id` to the sha256
 * of its `body`, as lowercase hex". The expected value is computed here with
 * node's own sha256 over the body text, never read off the implementation.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type ManagedRegion, regionHashes } from "../../src/init/regions.js";

/** The spec's oracle: sha256 of the body text, lowercase hex. */
function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function region(id: string, body: string, start = 0, end = body.length): ManagedRegion {
  return { id, body, start, end };
}

/** sha256 of the empty string, as a fixed constant rather than a recomputation. */
const SHA256_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const HEX_64 = /^[0-9a-f]{64}$/;

describe("regionHashes: acceptance criteria", () => {
  it("maps each region id to the sha256 of its body as lowercase hex", () => {
    const regions = [
      region("intro", "Hello, world.\n", 0, 40),
      region("rules", "- one\n- two\n", 41, 90),
    ];

    expect(regionHashes(regions)).toEqual({
      intro: sha256Hex("Hello, world.\n"),
      rules: sha256Hex("- one\n- two\n"),
    });
  });

  it("produces exactly one key per region id, and no extra keys", () => {
    const regions = [region("a", "aaa"), region("b", "bbb"), region("c", "ccc")];

    const result = regionHashes(regions);

    expect(Object.keys(result).sort()).toEqual(["a", "b", "c"]);
  });

  it("emits lowercase hex only, 64 characters, for every entry", () => {
    const regions = [
      region("upper-ish", "ABCDEF"),
      region("high-bytes", "ÿ"),
      region("unicode", "héllo \u{1f682} ünïcode"),
      region("empty", ""),
    ];

    const result = regionHashes(regions);

    for (const [id, hash] of Object.entries(result)) {
      expect(hash, `hash for ${id}`).toMatch(HEX_64);
      expect(hash, `hash for ${id} must be lowercase`).toBe(hash.toLowerCase());
    }
  });

  it("hashes an empty body to the sha256 of the empty string", () => {
    expect(regionHashes([region("blank", "")])).toEqual({
      blank: SHA256_EMPTY,
    });
  });

  it("yields an empty object for an empty region list", () => {
    const result = regionHashes([]);

    expect(result).toEqual({});
    expect(Object.keys(result)).toHaveLength(0);
  });

  it("hashes the body only, never the markers around it", () => {
    // The same body, taken from two files whose marker lines are indented
    // differently. The markers are not part of `body`, so re-indenting them
    // must not read as an edit to text the repo never touched.
    const body = "\nSome managed prose.\n";
    const flat = `<!-- ghostrail:managed id="x" -->${body}<!-- /ghostrail:managed -->`;
    const indented = `    <!-- ghostrail:managed id="x" -->${body}    <!-- /ghostrail:managed -->`;

    const flatHashes = regionHashes([region("x", body, 0, flat.length)]);
    const indentedHashes = regionHashes([region("x", body, 4, indented.length)]);

    expect(flatHashes.x).toBe(sha256Hex(body));
    expect(indentedHashes.x).toBe(flatHashes.x);
    // And it is emphatically not the hash of the whole block.
    expect(flatHashes.x).not.toBe(sha256Hex(flat));
    expect(indentedHashes.x).not.toBe(sha256Hex(indented));
  });
});

describe("regionHashes: must", () => {
  it("gives identical bodies the same hash whatever their ids are", () => {
    const body = "shared body text\n";
    const result = regionHashes([
      region("first-id", body, 0, 100),
      region("a-totally-different-id", body, 0, 100),
    ]);

    expect(result["first-id"]).toBe(result["a-totally-different-id"]);
    expect(result["first-id"]).toBe(sha256Hex(body));
  });

  it("gives identical bodies the same hash whatever their offsets are", () => {
    const body = "shared body text\n";
    const result = regionHashes([
      region("near", body, 0, 10),
      region("far", body, 987_654, 1_000_000),
    ]);

    expect(result.near).toBe(result.far);
    expect(result.near).toBe(sha256Hex(body));
  });

  it("gives different bodies different hashes", () => {
    const result = regionHashes([region("a", "alpha"), region("b", "beta"), region("c", "gamma")]);

    const values = Object.values(result);
    expect(new Set(values).size).toBe(values.length);
  });

  it("distinguishes bodies that differ only by trailing whitespace", () => {
    const result = regionHashes([
      region("bare", "text"),
      region("trailing-space", "text "),
      region("trailing-newline", "text\n"),
      region("trailing-crlf", "text\r\n"),
    ]);

    const values = Object.values(result);
    expect(new Set(values).size).toBe(4);
    expect(result.bare).toBe(sha256Hex("text"));
    expect(result["trailing-space"]).toBe(sha256Hex("text "));
    expect(result["trailing-newline"]).toBe(sha256Hex("text\n"));
    expect(result["trailing-crlf"]).toBe(sha256Hex("text\r\n"));
  });

  it("distinguishes bodies that differ only by leading indentation", () => {
    const result = regionHashes([
      region("flush", "line one\nline two\n"),
      region("indented", "  line one\n  line two\n"),
    ]);

    expect(result.flush).not.toBe(result.indented);
  });

  it("does not let `start` affect the hash", () => {
    const body = "offsets are not content";
    const atZero = regionHashes([region("r", body, 0, 50)]);
    const shifted = regionHashes([region("r", body, 12_345, 50)]);

    expect(shifted.r).toBe(atZero.r);
    expect(shifted.r).toBe(sha256Hex(body));
  });

  it("does not let `end` affect the hash", () => {
    const body = "offsets are not content";
    const short = regionHashes([region("r", body, 7, 8)]);
    const long = regionHashes([region("r", body, 7, 2_000_000)]);

    expect(long.r).toBe(short.r);
    expect(long.r).toBe(sha256Hex(body));
  });

  it("depends only on id and body, not on extra properties carried by the region", () => {
    const body = "body under test";
    const plain = regionHashes([region("r", body, 1, 2)]);
    const decorated = regionHashes([
      {
        id: "r",
        body,
        start: 900,
        end: 901,
        // Extra fields a future ManagedRegion might carry; they are not part
        // of the baseline the spec defines.
        marker: '<!-- ghostrail:managed id="r" -->',
        file: "prompts/plan.md",
      } as unknown as ManagedRegion,
    ]);

    expect(decorated.r).toBe(plain.r);
    expect(decorated.r).toBe(sha256Hex(body));
  });

  it("is deterministic across repeated calls with equivalent input", () => {
    const body = "stable across calls\n";
    const first = regionHashes([region("r", body, 0, 5)]);
    const second = regionHashes([region("r", body, 0, 5)]);
    const third = regionHashes([region("r", body, 4_096, 8_192)]);

    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("hashes long and multi-byte bodies as UTF-8 text", () => {
    const long = `${"x".repeat(100_000)}\n\u{1f682} caboose\n`;
    const result = regionHashes([region("long", long)]);

    expect(result.long).toBe(sha256Hex(long));
  });

  it("keys the result by the id verbatim, including unusual ids", () => {
    const ids = [
      "plain",
      "with-dash",
      "with.dot",
      "with space",
      "UPPER",
      "__proto__is_not_special",
      "ünïcode-id",
    ];
    const regions = ids.map((id, i) => region(id, `body ${i}`, i, i + 1));

    const result = regionHashes(regions);

    for (const [i, id] of ids.entries()) {
      expect(Object.prototype.hasOwnProperty.call(result, id), `key ${id}`).toBe(true);
      expect(result[id]).toBe(sha256Hex(`body ${i}`));
    }
  });
});

describe("regionHashes: must not", () => {
  it("does not mutate the array it is given", () => {
    const regions = [region("a", "alpha", 0, 10), region("b", "beta", 11, 20)];
    const snapshot = structuredClone(regions);

    regionHashes(regions);

    expect(regions).toEqual(snapshot);
    expect(regions).toHaveLength(2);
  });

  it("does not mutate any region object in the array", () => {
    const first = region("a", "alpha", 0, 10);
    const second = region("b", "beta", 11, 20);
    const firstKeys = Object.keys(first);

    regionHashes([first, second]);

    expect(first).toEqual({ id: "a", body: "alpha", start: 0, end: 10 });
    expect(second).toEqual({ id: "b", body: "beta", start: 11, end: 20 });
    // No stashed hash, no bookkeeping property snuck onto the region.
    expect(Object.keys(first)).toEqual(firstKeys);
  });

  it("does not replace the region objects in the array with new ones", () => {
    const first = region("a", "alpha");
    const second = region("b", "beta");
    const regions = [first, second];

    regionHashes(regions);

    expect(regions[0]).toBe(first);
    expect(regions[1]).toBe(second);
  });

  it("does not write through frozen regions in a frozen array", () => {
    const regions = Object.freeze([
      Object.freeze(region("a", "alpha", 0, 10)),
      Object.freeze(region("b", "", 11, 20)),
    ]) as unknown as ManagedRegion[];

    // Module code is strict, so a frozen input throws on any write attempt.
    // This fails loudly if the function mutates what it was handed.
    expect(() => regionHashes(regions)).not.toThrow();
    expect(regionHashes(regions)).toEqual({
      a: sha256Hex("alpha"),
      b: SHA256_EMPTY,
    });
  });

  it("does not throw on an empty array", () => {
    expect(() => regionHashes([])).not.toThrow();
  });

  it("does not throw on an empty body", () => {
    expect(() => regionHashes([region("blank", "", 0, 0)])).not.toThrow();
  });

  it("does not throw when every region has an empty body", () => {
    expect(() => regionHashes([region("a", "", 0, 0), region("b", "", 1, 1)])).not.toThrow();

    expect(regionHashes([region("a", ""), region("b", "")])).toEqual({
      a: SHA256_EMPTY,
      b: SHA256_EMPTY,
    });
  });

  it("does not return a mapping that reports prototype keys as its own entries", () => {
    const result = regionHashes([region("only", "body")]);

    expect(Object.keys(result)).toEqual(["only"]);
    expect(Object.prototype.hasOwnProperty.call(result, "toString")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, "constructor")).toBe(false);
  });
});

describe("regionHashes: behavior on duplicate ids", () => {
  it("produces one entry for an id that appears twice", () => {
    const regions = [region("dupe", "first body", 0, 10), region("dupe", "second body", 11, 20)];

    const result = regionHashes(regions);

    expect(Object.keys(result)).toEqual(["dupe"]);
    // The spec fixes the count, not which body wins. It must still be the
    // sha256 of one of the two bodies, not a blend or a concatenation.
    expect([sha256Hex("first body"), sha256Hex("second body")]).toContain(result.dupe);
    expect(result.dupe).not.toBe(sha256Hex("first bodysecond body"));
  });

  it("produces one entry per distinct id when duplicates are mixed with others", () => {
    const regions = [
      region("a", "alpha", 0, 5),
      region("dupe", "one", 6, 10),
      region("b", "beta", 11, 15),
      region("dupe", "two", 16, 20),
    ];

    expect(Object.keys(regionHashes(regions)).sort()).toEqual(["a", "b", "dupe"]);
  });
});

/**
 * Property-based tests for `parseRegions`, derived from
 * `specs/prompt-regions.spec.md` (the spec text shipped with this request).
 *
 * The oracle here is the spec, not the implementation: nothing in this file was
 * written by reading the parser. Every `fc.assert` is seeded so a failure is
 * reproducible.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseRegions } from "../../src/init/regions.js";

/**
 * Indexed access with strict-mode `undefined` narrowed away. Throws rather than
 * asserting, so a genuinely missing element fails loudly instead of silently
 * comparing against undefined.
 */
function at<T>(items: readonly T[] | Record<string, T>, index: number | string): T {
  const value = (items as Record<string | number, T | undefined>)[index];
  if (value === undefined) throw new Error(`no element at ${String(index)}`);
  return value;
}

const RUNS = { seed: 42, numRuns: 100 } as const;
const SMALL_RUNS = { seed: 42, numRuns: 50 } as const;

type Region = { id: string; body: string; start: number; end: number };
type Parse = { ok: true; regions: Region[] } | { ok: false; error: string };

/** `[a-z0-9][a-z0-9-]*` */
const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
const HEAD = [...LOWER, ...DIGITS];
const TAIL = [...LOWER, ...DIGITS, "-"];

const idArb: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom(...HEAD), fc.string({ unit: fc.constantFrom(...TAIL), maxLength: 12 }))
  .map(([head, tail]) => head + tail);

/**
 * Text that provably contains no marker: it contains no `<` at all, so no HTML
 * comment can form inside it.
 */
const safeChars = [
  ...LOWER,
  ...DIGITS,
  " ",
  "\n",
  "\t",
  ".",
  ",",
  ":",
  ";",
  "#",
  "*",
  "_",
  "-",
  "/",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  "!",
  "?",
  "'",
  '"',
  ">",
];
const bodyArb = fc.string({ unit: fc.constantFrom(...safeChars), maxLength: 40 });
const fillerArb = fc.string({ unit: fc.constantFrom(...safeChars), maxLength: 25 });

const ws0 = fc.string({ unit: fc.constantFrom(" ", "\t"), maxLength: 2 });
const ws1 = fc.string({ unit: fc.constantFrom(" ", "\t"), minLength: 1, maxLength: 3 });

type OpenWs = [string, string, string];
type CloseWs = [string, string];
const openWsArb: fc.Arbitrary<OpenWs> = fc.tuple(ws0, ws1, ws0);
const closeWsArb: fc.Arbitrary<CloseWs> = fc.tuple(ws0, ws0);

function openMarker(id: string, w: OpenWs = [" ", " ", " "]): string {
  return `<!--${at(w, 0)}ghostrail:managed${at(w, 1)}id="${id}"${at(w, 2)}-->`;
}
function closeMarker(w: CloseWs = [" ", " "]): string {
  return `<!--${at(w, 0)}/ghostrail:managed${at(w, 1)}-->`;
}

interface Block {
  id: string;
  body: string;
}

interface Doc {
  text: string;
  expected: Region[];
}

const blockArb: fc.Arbitrary<Block> = fc.record({ id: idArb, body: bodyArb });

/** A well-formed document plus the exact regions the spec says it must yield. */
const wellFormedDocArb: fc.Arbitrary<Doc> = fc
  .uniqueArray(blockArb, { minLength: 1, maxLength: 4, selector: (b) => b.id })
  .chain((blocks) =>
    fc.tuple(
      fc.constant(blocks),
      fc.array(fillerArb, { minLength: blocks.length + 1, maxLength: blocks.length + 1 }),
      fc.array(openWsArb, { minLength: blocks.length, maxLength: blocks.length }),
      fc.array(closeWsArb, { minLength: blocks.length, maxLength: blocks.length }),
    ),
  )
  .map(([blocks, fillers, opens, closes]) => {
    let text = "";
    const expected: Region[] = [];
    blocks.forEach((block, i) => {
      text += at(fillers, i);
      const start = text.length;
      text += openMarker(block.id, at(opens, i)) + block.body + closeMarker(at(closes, i));
      expected.push({ id: block.id, body: block.body, start, end: text.length });
    });
    text += at(fillers, blocks.length);
    return { text, expected };
  });

function assertMalformed(result: Parse): void {
  expect(result.ok).toBe(false);
  const err = (result as { ok: false; error: string }).error;
  expect(typeof err).toBe("string");
  expect(err.length).toBeGreaterThan(0);
  // "Must not return a partial region list alongside an error."
  const regions = (result as unknown as { regions?: unknown }).regions;
  expect(Array.isArray(regions) && regions.length > 0).toBe(false);
}

describe("parseRegions (property)", () => {
  it("returns every marked region with exact id, body, and offsets", () => {
    fc.assert(
      fc.property(wellFormedDocArb, ({ text, expected }) => {
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.regions.length).toBe(expected.length);
        result.regions.forEach((region, i) => {
          // id read exactly as written between the quotes
          expect(region.id).toBe(at(expected, i).id);
          // body is exclusive of both markers
          expect(region.body).toBe(at(expected, i).body);
          expect(region.start).toBe(at(expected, i).start);
          expect(region.end).toBe(at(expected, i).end);
        });
      }),
      RUNS,
    );
  });

  it("slicing start..end reproduces the whole block, markers included", () => {
    fc.assert(
      fc.property(wellFormedDocArb, ({ text }) => {
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        for (const region of result.regions) {
          const block = text.slice(region.start, region.end);
          expect(block.startsWith("<!--")).toBe(true);
          expect(block.endsWith("-->")).toBe(true);
          expect(block.includes("ghostrail:managed")).toBe(true);
          expect(block.includes(`id="${region.id}"`)).toBe(true);
          expect(block.includes(region.body)).toBe(true);
          // The body sits strictly inside the block, markers excluded.
          expect(block.length).toBeGreaterThan(region.body.length);
        }
      }),
      RUNS,
    );
  });

  it("returns regions in document order, non-overlapping", () => {
    fc.assert(
      fc.property(wellFormedDocArb, ({ text }) => {
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        for (let i = 1; i < result.regions.length; i += 1) {
          const prev = at(result.regions, i - 1);
          const cur = at(result.regions, i);
          expect(cur.start).toBeGreaterThan(prev.start);
          expect(cur.start).toBeGreaterThanOrEqual(prev.end);
        }
        for (const region of result.regions) {
          expect(region.start).toBeGreaterThanOrEqual(0);
          expect(region.end).toBeGreaterThan(region.start);
          expect(region.end).toBeLessThanOrEqual(text.length);
        }
      }),
      RUNS,
    );
  });

  it("re-parsing a single extracted block yields that block alone at 0..length", () => {
    fc.assert(
      fc.property(wellFormedDocArb, ({ text }) => {
        const first = parseRegions(text) as Parse;
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        for (const region of first.regions) {
          const block = text.slice(region.start, region.end);
          const again = parseRegions(block) as Parse;
          expect(again.ok).toBe(true);
          if (!again.ok) return;
          expect(again.regions.length).toBe(1);
          expect(at(again.regions, 0).id).toBe(region.id);
          expect(at(again.regions, 0).body).toBe(region.body);
          expect(at(again.regions, 0).start).toBe(0);
          expect(at(again.regions, 0).end).toBe(block.length);
        }
      }),
      SMALL_RUNS,
    );
  });

  it("text with no markers at all is well-formed and yields no regions", () => {
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom(...safeChars), maxLength: 80 }), (text) => {
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.regions).toEqual([]);
      }),
      RUNS,
    );
  });

  it("tolerates any whitespace inside a marker: same ids and bodies either way", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(blockArb, { minLength: 1, maxLength: 3, selector: (b) => b.id }),
        fc.array(openWsArb, { minLength: 3, maxLength: 3 }),
        fc.array(closeWsArb, { minLength: 3, maxLength: 3 }),
        (blocks, opens, closes) => {
          const tight = blocks
            .map((b) => `${openMarker(b.id, ["", " ", ""])}${b.body}${closeMarker(["", ""])}`)
            .join("\n");
          const loose = blocks
            .map(
              (b, i) => `${openMarker(b.id, at(opens, i))}${b.body}${closeMarker(at(closes, i))}`,
            )
            .join("\n");
          const a = parseRegions(tight) as Parse;
          const b = parseRegions(loose) as Parse;
          expect(a.ok).toBe(true);
          expect(b.ok).toBe(true);
          if (!a.ok || !b.ok) return;
          expect(a.regions.map((r) => [r.id, r.body])).toEqual(
            blocks.map((blk) => [blk.id, blk.body]),
          );
          expect(b.regions.map((r) => [r.id, r.body])).toEqual(
            a.regions.map((r) => [r.id, r.body]),
          );
        },
      ),
      RUNS,
    );
  });

  it("accepts empty and multi-line bodies", () => {
    fc.assert(
      fc.property(idArb, fc.array(fillerArb, { minLength: 0, maxLength: 6 }), (id, lines) => {
        const body = lines.join("\n");
        const text = `${openMarker(id)}${body}${closeMarker()}`;
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.regions.length).toBe(1);
        expect(at(result.regions, 0).id).toBe(id);
        expect(at(result.regions, 0).body).toBe(body);
      }),
      RUNS,
    );
  });

  it("is pure: the same text parses to the same result every time", () => {
    fc.assert(
      fc.property(wellFormedDocArb, ({ text }) => {
        expect(parseRegions(text)).toEqual(parseRegions(text));
      }),
      SMALL_RUNS,
    );
  });

  it("never throws on any string input", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        let result: Parse | undefined;
        expect(() => {
          result = parseRegions(text) as Parse;
        }).not.toThrow();
        expect(typeof (result as Parse).ok).toBe("boolean");
        if ((result as Parse).ok) {
          expect(Array.isArray((result as { ok: true; regions: Region[] }).regions)).toBe(true);
        } else {
          expect(typeof (result as { ok: false; error: string }).error).toBe("string");
        }
      }),
      RUNS,
    );
  });

  it("never throws on adversarial marker soup", () => {
    const fragment = fc.constantFrom(
      "<!--",
      "-->",
      "<!-- ",
      " -->",
      "ghostrail:managed",
      "/ghostrail:managed",
      ' id="a"',
      'id="A"',
      'id=""',
      'id="-x"',
      "id=",
      '"',
      "--",
      "<",
      ">",
      "\n",
      "\t",
      "text",
      '<!-- ghostrail:managed id="x" -->',
      "<!-- /ghostrail:managed -->",
      "<!-- ghostrail:managed -->",
    );
    fc.assert(
      fc.property(fc.array(fragment, { maxLength: 14 }), (parts) => {
        const text = parts.join("");
        let result: Parse | undefined;
        expect(() => {
          result = parseRegions(text) as Parse;
        }).not.toThrow();
        expect(typeof (result as Parse).ok).toBe("boolean");
      }),
      RUNS,
    );
  });

  it("rejects an opening marker that never closes", () => {
    fc.assert(
      fc.property(idArb, fillerArb, fillerArb, (id, before, after) => {
        const text = `${before}${openMarker(id)}${after}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("rejects a well-formed region followed by an unclosed one", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { minLength: 2, maxLength: 2 }),
        bodyArb,
        bodyArb,
        ([first, second]: string[], bodyA, bodyB) => {
          const text = `${openMarker(first as string)}${bodyA}${closeMarker()}\n${openMarker(second as string)}${bodyB}`;
          assertMalformed(parseRegions(text) as Parse);
        },
      ),
      RUNS,
    );
  });

  it("rejects a closing marker with no opening marker before it", () => {
    fc.assert(
      fc.property(fillerArb, fillerArb, (before, after) => {
        const text = `${before}${closeMarker()}${after}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("rejects an extra closing marker after a complete region", () => {
    fc.assert(
      fc.property(idArb, bodyArb, fillerArb, (id, body, tail) => {
        const text = `${openMarker(id)}${body}${closeMarker()}${tail}${closeMarker()}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("rejects nested regions", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { minLength: 2, maxLength: 2 }),
        bodyArb,
        bodyArb,
        ([outer, inner]: string[], bodyA, bodyB) => {
          const text =
            `${openMarker(outer as string)}${bodyA}${openMarker(inner as string)}${bodyB}` +
            `${closeMarker()}${closeMarker()}`;
          assertMalformed(parseRegions(text) as Parse);
        },
      ),
      RUNS,
    );
  });

  it("rejects a re-opened region even when the ids differ and nothing closes twice", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { minLength: 2, maxLength: 2 }),
        bodyArb,
        ([first, second]: string[], body) => {
          const text = `${openMarker(first as string)}${body}${openMarker(second as string)}${body}${closeMarker()}`;
          assertMalformed(parseRegions(text) as Parse);
        },
      ),
      RUNS,
    );
  });

  it("rejects two regions with the same id", () => {
    fc.assert(
      fc.property(idArb, bodyArb, bodyArb, fillerArb, (id, bodyA, bodyB, between) => {
        const text =
          `${openMarker(id)}${bodyA}${closeMarker()}${between}` +
          `${openMarker(id)}${bodyB}${closeMarker()}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("rejects any id outside [a-z0-9][a-z0-9-]*", () => {
    const badChar = fc.constantFrom("A", "Z", "M", "_", ".", " ", "!", "$", "/", "+", "9é");
    const invalidIdArb = fc.oneof(
      fc.constant(""),
      fc.constant("-"),
      fc.constant("_"),
      fc.constant("."),
      fc.constant("A"),
      idArb.map((id) => `-${id}`),
      fc.tuple(idArb, badChar).map(([id, c]) => `${id}${c}`),
      fc.tuple(idArb, badChar).map(([id, c]) => `${id.slice(0, 1)}${c}${id.slice(1)}`),
      badChar.map((c) => c),
    );
    fc.assert(
      fc.property(invalidIdArb, bodyArb, (id, body) => {
        const text = `${openMarker(id)}${body}${closeMarker()}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("rejects the whole file when one region among several has an invalid id", () => {
    fc.assert(
      fc.property(idArb, idArb, bodyArb, (good, seed, body) => {
        const bad = `-${seed}`;
        const text =
          `${openMarker(good)}${body}${closeMarker()}\n` +
          `${openMarker(bad)}${body}${closeMarker()}`;
        assertMalformed(parseRegions(text) as Parse);
      }),
      RUNS,
    );
  });

  it("yields the error alone, with no region list, on any malformed text", () => {
    const malformedArb = fc.oneof(
      idArb.map((id) => openMarker(id)),
      fc.constant(closeMarker()),
      idArb.map((id) => `${openMarker(id)}${closeMarker()}${closeMarker()}`),
      idArb.map((id) => `${openMarker(id)}${openMarker(id)}${closeMarker()}`),
      idArb.map((id) => `${openMarker(id)}a${closeMarker()}${openMarker(id)}b${closeMarker()}`),
      idArb.map((id) => `${openMarker(`-${id}`)}x${closeMarker()}`),
      fc.constant(`${openMarker("")}x${closeMarker()}`),
    );
    fc.assert(
      fc.property(malformedArb, (text) => {
        const result = parseRegions(text) as Parse;
        expect(result.ok).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(result, "regions")).toBe(false);
      }),
      RUNS,
    );
  });

  it("never reports a region whose id it did not read from a marker", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const result = parseRegions(text) as Parse;
        if (!result.ok) return;
        for (const region of result.regions) {
          expect(region.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
          expect(text.includes(`id="${region.id}"`)).toBe(true);
          expect(text.slice(region.start, region.end)).toContain(region.body);
        }
      }),
      RUNS,
    );
  });
});

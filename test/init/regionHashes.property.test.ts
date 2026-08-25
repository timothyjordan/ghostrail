import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { regionHashes } from "../../src/init/regions.js";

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

/**
 * Property tests for `regionHashes`, derived only from the spec:
 *
 *   - Returns an object mapping each region's `id` to the sha256 of its `body`,
 *     as lowercase hex.
 *   - Hashes the body only, never the markers around it.
 *   - An empty region list yields an empty object.
 *   - Identical bodies hash identically, whatever the ids or offsets.
 *   - Different bodies hash differently.
 *   - The result depends only on `id` and `body`; `start`/`end` must not affect it.
 *   - Must not mutate the array it is given, nor any region in it.
 *   - Must not throw on an empty array or on an empty body.
 *   - When two regions share an id, the result has one entry for that id.
 */

interface Region {
  id: string;
  body: string;
  start: number;
  end: number;
}

const RUNS = { seed: 42, numRuns: 100 } as const;

/** Independent oracle: sha256 of the body, lowercase hex. */
function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const idArb = fc.string({ minLength: 1, maxLength: 24 });
const bodyArb = fc.oneof(
  fc.string(),
  fc.string({ unit: "grapheme" }),
  fc.constantFrom("", "\n", "  ", "a\nb\n", "line\r\nline"),
);
const offsetArb = fc.nat({ max: 100000 });

const regionArb: fc.Arbitrary<Region> = fc.record({
  id: idArb,
  body: bodyArb,
  start: offsetArb,
  end: offsetArb,
});

/** Regions with distinct ids, the shape `parseRegions` actually produces. */
const uniqueRegionsArb = fc.uniqueArray(regionArb, {
  selector: (r) => r.id,
  maxLength: 8,
});

function snapshot(regions: Region[]): string {
  return JSON.stringify(regions);
}

describe("regionHashes (property)", () => {
  it("maps every region id to the sha256 hex of its body", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        const result = regionHashes(regions as never);
        for (const region of regions) {
          expect(at(result, region.id)).toBe(sha256Hex(region.body));
        }
      }),
      RUNS,
    );
  });

  it("produces exactly one key per distinct id and no extras", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        const result = regionHashes(regions as never);
        const expectedIds = [...new Set(regions.map((r) => r.id))].sort();
        expect(Object.keys(result).sort()).toEqual(expectedIds);
      }),
      RUNS,
    );
  });

  it("emits only lowercase 64-character hex digests", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        const result = regionHashes(regions as never);
        for (const value of Object.values(result)) {
          expect(typeof value).toBe("string");
          expect(value).toMatch(/^[0-9a-f]{64}$/);
        }
      }),
      RUNS,
    );
  });

  it("yields an empty object for an empty region list, without throwing", () => {
    fc.assert(
      fc.property(fc.constant([] as Region[]), (regions) => {
        const result = regionHashes(regions as never);
        expect(result).toEqual({});
        expect(Object.keys(result)).toHaveLength(0);
      }),
      RUNS,
    );
  });

  it("does not throw on an empty body, and hashes it as the empty string", () => {
    fc.assert(
      fc.property(idArb, offsetArb, offsetArb, (id, start, end) => {
        const regions: Region[] = [{ id, body: "", start, end }];
        const result = regionHashes(regions as never);
        expect(at(result, id)).toBe(sha256Hex(""));
      }),
      RUNS,
    );
  });

  it("hashes identical bodies identically whatever the ids and offsets are", () => {
    fc.assert(
      fc.property(
        fc.tuple(idArb, idArb).filter(([a, b]) => a !== b),
        bodyArb,
        offsetArb,
        offsetArb,
        offsetArb,
        offsetArb,
        ([idA, idB], body, startA, endA, startB, endB) => {
          const regions: Region[] = [
            { id: idA, body, start: startA, end: endA },
            { id: idB, body, start: startB, end: endB },
          ];
          const result = regionHashes(regions as never);
          expect(at(result, idA)).toBe(at(result, idB));
        },
      ),
      RUNS,
    );
  });

  it("hashes different bodies to different values", () => {
    fc.assert(
      fc.property(
        fc.tuple(idArb, idArb).filter(([a, b]) => a !== b),
        fc.tuple(bodyArb, bodyArb).filter(([a, b]) => a !== b),
        offsetArb,
        offsetArb,
        ([idA, idB], [bodyA, bodyB], start, end) => {
          const regions: Region[] = [
            { id: idA, body: bodyA, start, end },
            { id: idB, body: bodyB, start, end },
          ];
          const result = regionHashes(regions as never);
          expect(at(result, idA)).not.toBe(at(result, idB));
        },
      ),
      RUNS,
    );
  });

  it("ignores start and end entirely: only id and body decide the result", () => {
    fc.assert(
      fc.property(
        uniqueRegionsArb,
        fc.array(fc.tuple(offsetArb, offsetArb), { minLength: 8, maxLength: 8 }),
        (regions, offsets) => {
          const moved = regions.map((r, i) => ({
            id: r.id,
            body: r.body,
            start: at(offsets, i % offsets.length)[0],
            end: at(offsets, i % offsets.length)[1],
          }));
          expect(regionHashes(moved as never)).toEqual(regionHashes(regions as never));
        },
      ),
      RUNS,
    );
  });

  it("never mutates the array it is given, nor any region in it", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        const before = snapshot(regions);
        const originalRefs = [...regions];
        regionHashes(regions as never);
        expect(snapshot(regions)).toBe(before);
        expect(regions).toHaveLength(originalRefs.length);
        regions.forEach((r, i) => {
          expect(r).toBe(at(originalRefs, i));
        });
      }),
      RUNS,
    );
  });

  it("does not read the markers around a body: reindenting markers cannot change a hash", () => {
    // The marker text lives outside `body` by definition (`body` is "text
    // between the markers, exclusive of both"), so two parses of the same
    // region with differently formatted markers differ only in offsets.
    fc.assert(
      fc.property(idArb, bodyArb, offsetArb, offsetArb, (id, body, shift, pad) => {
        const tight: Region[] = [{ id, body, start: 0, end: body.length }];
        const reindented: Region[] = [{ id, body, start: shift, end: shift + pad + body.length }];
        expect(regionHashes(reindented as never)).toEqual(regionHashes(tight as never));
      }),
      RUNS,
    );
  });

  it("is idempotent: calling it twice on the same input gives an equal result", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        expect(regionHashes(regions as never)).toEqual(regionHashes(regions as never));
      }),
      RUNS,
    );
  });

  it("does not depend on region order", () => {
    fc.assert(
      fc.property(uniqueRegionsArb, (regions) => {
        const reversed = [...regions].reverse();
        expect(regionHashes(reversed as never)).toEqual(regionHashes(regions as never));
      }),
      RUNS,
    );
  });

  it("collapses regions sharing an id into a single entry", () => {
    fc.assert(
      fc.property(idArb, bodyArb, bodyArb, offsetArb, offsetArb, (id, bodyA, bodyB, start, end) => {
        const regions: Region[] = [
          { id, body: bodyA, start, end },
          { id, body: bodyB, start: start + 1, end: end + 1 },
        ];
        const result = regionHashes(regions as never);
        expect(Object.keys(result)).toEqual([id]);
        expect([sha256Hex(bodyA), sha256Hex(bodyB)]).toContain(at(result, id));
      }),
      RUNS,
    );
  });

  it("never throws for any well-formed region list", () => {
    fc.assert(
      fc.property(fc.array(regionArb, { maxLength: 10 }), (regions) => {
        expect(() => regionHashes(regions as never)).not.toThrow();
      }),
      RUNS,
    );
  });
});

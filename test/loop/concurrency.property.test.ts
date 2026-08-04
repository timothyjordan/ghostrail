import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../../src/loop/concurrency.js";

/**
 * Spec-derived oracle for
 *   mapWithConcurrency<T, R>(
 *     items: readonly T[],
 *     limit: number,
 *     fn: (item: T, index: number) => Promise<R>,
 *   ): Promise<R[]>
 *
 * Contract (from the specification, NOT the implementation):
 *  - Order preserved: result[i] === resolved value of fn(items[i], i), in input
 *    order regardless of completion order.
 *  - fn receives the correct (item, index) pair for each position.
 *  - Completeness: fn is called exactly once per item; results.length === items.length.
 *  - Concurrency cap: never more than `cap` calls of fn in flight simultaneously,
 *    where cap is `limit` clamped to a whole number >= 1:
 *      - non-finite or < 1 (0, -5, NaN, Infinity) => 1
 *      - otherwise Math.floor(limit)
 *    A limit larger than items.length just caps at items.length effectively.
 *  - Empty items => resolves to [] and never calls fn.
 */

/** The intended cap derivation, straight from the spec text. */
function expectedCap(limit: number): number {
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.floor(limit);
}

/** A real microtask-ish delay so that concurrent overlap is observable. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("mapWithConcurrency (example-based, spec-only oracle)", () => {
  it("empty items resolves to [] and never calls fn", async () => {
    let calls = 0;
    const fn = async (): Promise<number> => {
      calls += 1;
      return 0;
    };
    const result = await mapWithConcurrency([], 3, fn);
    expect(result).toEqual([]);
    expect(calls).toBe(0);
  });

  it("preserves input order even when later indices resolve sooner", async () => {
    const items = [0, 1, 2, 3, 4, 5];
    // Earlier indices take longer, later indices resolve sooner.
    const fn = async (item: number, index: number): Promise<string> => {
      await delay((items.length - index) * 5);
      return `v${item}@${index}`;
    };
    const result = await mapWithConcurrency(items, 2, fn);
    expect(result).toEqual(items.map((item, index) => `v${item}@${index}`));
  });

  it("passes the correct (item, index) pair for each position", async () => {
    const items = ["a", "b", "c", "d"];
    const seen: Array<[string, number]> = [];
    const fn = async (item: string, index: number): Promise<number> => {
      seen.push([item, index]);
      await delay(1);
      return index;
    };
    const result = await mapWithConcurrency(items, 3, fn);
    expect(result).toEqual([0, 1, 2, 3]);
    // Every (item, index) pair must match the input positions (any call order).
    const sorted = [...seen].sort((a, b) => a[1] - b[1]);
    expect(sorted).toEqual(items.map((item, index): [string, number] => [item, index]));
  });

  it("calls fn exactly once per item", async () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    const counts = new Map<number, number>();
    const fn = async (item: number): Promise<number> => {
      counts.set(item, (counts.get(item) ?? 0) + 1);
      await delay(1);
      return item * 2;
    };
    const result = await mapWithConcurrency(items, 4, fn);
    expect(result).toEqual(items.map((i) => i * 2));
    expect(counts.size).toBe(items.length);
    for (const item of items) {
      expect(counts.get(item)).toBe(1);
    }
  });

  it.each([
    { limit: 1, name: "limit 1" },
    { limit: 2, name: "limit 2" },
    { limit: 5, name: "limit 5" },
    { limit: 100, name: "limit > length" },
    { limit: 0, name: "invalid 0" },
    { limit: -1, name: "invalid -1" },
    { limit: Number.NaN, name: "invalid NaN" },
  ])("respects the concurrency cap for $name", async ({ limit }) => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    const cap = expectedCap(limit);
    let inFlight = 0;
    let maxInFlight = 0;
    const fn = async (item: number): Promise<number> => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(3);
      inFlight -= 1;
      return item;
    };
    const result = await mapWithConcurrency(items, limit, fn);
    expect(result).toEqual(items);
    const effectiveCap = Math.min(cap, items.length);
    expect(maxInFlight).toBeLessThanOrEqual(effectiveCap);
    // With enough items to saturate the pool, the cap should actually be reached.
    expect(maxInFlight).toBe(effectiveCap);
  });

  it("invalid limits behave strictly sequentially (max in-flight 1)", async () => {
    for (const limit of [0, -1, -5, Number.NaN]) {
      const items = [1, 2, 3, 4, 5];
      let inFlight = 0;
      let maxInFlight = 0;
      const fn = async (item: number): Promise<number> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(2);
        inFlight -= 1;
        return item;
      };
      const result = await mapWithConcurrency(items, limit, fn);
      expect(result).toEqual(items);
      expect(maxInFlight).toBe(1);
    }
  });
});

const RUN_OPTS = { seed: 4242, numRuns: 120 } as const;

describe("mapWithConcurrency (property-based, spec-only oracle)", () => {
  it("preserves order and completeness for arbitrary items/limits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: -1000, max: 1000 }), { maxLength: 25 }),
        fc.integer({ min: 1, max: 8 }),
        async (items, limit) => {
          const fn = async (item: number, index: number): Promise<string> => {
            // Later indices resolve sooner, to stress ordering.
            await delay((items.length - index) % 5);
            return `${item}:${index}`;
          };
          const result = await mapWithConcurrency(items, limit, fn);
          expect(result).toEqual(items.map((item, index) => `${item}:${index}`));
        },
      ),
      RUN_OPTS,
    );
  });

  it("never exceeds cap in-flight, and reaches cap when saturable", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Enough items to saturate the pool for small caps.
        fc.integer({ min: 0, max: 20 }),
        // Include invalid limits (0, negatives, NaN) which must clamp to 1.
        fc.oneof(
          fc.integer({ min: -5, max: 10 }),
          fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY),
          fc.double({ min: 0.5, max: 6, noNaN: true }),
        ),
        async (n, limit) => {
          const items = Array.from({ length: n }, (_, i) => i);
          const cap = expectedCap(limit);
          const effectiveCap = Math.min(cap, Math.max(items.length, 1));

          let inFlight = 0;
          let maxInFlight = 0;
          const fn = async (item: number): Promise<number> => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(1);
            inFlight -= 1;
            return item;
          };

          const result = await mapWithConcurrency(items, limit, fn);
          expect(result).toEqual(items);
          expect(maxInFlight).toBeLessThanOrEqual(effectiveCap);
          if (items.length >= cap && items.length > 0) {
            expect(maxInFlight).toBe(cap);
          }
          if (items.length === 0) {
            expect(maxInFlight).toBe(0);
          }
        },
      ),
      RUN_OPTS,
    );
  });

  it("calls fn exactly once per item with the right (item,index) pair", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ maxLength: 6 }), { maxLength: 20 }),
        fc.integer({ min: 1, max: 6 }),
        async (items, limit) => {
          const seenIndexCount = new Map<number, number>();
          const fn = async (item: string, index: number): Promise<string> => {
            seenIndexCount.set(index, (seenIndexCount.get(index) ?? 0) + 1);
            await delay(1);
            // Encode both item and index so the ordering oracle checks the pair.
            return `${index}=${item}`;
          };
          const result = await mapWithConcurrency(items, limit, fn);
          expect(result).toEqual(items.map((item, index) => `${index}=${item}`));
          expect(seenIndexCount.size).toBe(items.length);
          for (let i = 0; i < items.length; i += 1) {
            expect(seenIndexCount.get(i)).toBe(1);
          }
        },
      ),
      RUN_OPTS,
    );
  });
});

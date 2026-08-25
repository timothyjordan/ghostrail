import fc from "fast-check";
/**
 * Property tests for `isUnderRoot` (src/global/tempdir.ts).
 *
 * Oracle: specs/init-declines-temp-dirs.spec.md, "`isUnderRoot`". The path
 * is at or under a root when it equals the root, or is nested under it by
 * path *component*, never by bare string prefix.
 */
import { describe, expect, it } from "vitest";
import { isUnderRoot } from "../../src/global/tempdir.js";

const RUNS = 300;

const segmentArb = fc.stringMatching(/^[a-z][a-z0-9._-]{0,10}$/).filter((s) => s.length > 0);
const rootArb = fc
  .array(segmentArb, { minLength: 1, maxLength: 4 })
  .map((segments) => `/${segments.join("/")}`);

describe("isUnderRoot properties", () => {
  it("a root is under itself", () => {
    fc.assert(
      fc.property(rootArb, (root) => {
        expect(isUnderRoot(root, [root])).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it("any descendant built by appending segments is under the root", () => {
    fc.assert(
      fc.property(rootArb, fc.array(segmentArb, { minLength: 1, maxLength: 5 }), (root, extra) => {
        const descendant = `${root}/${extra.join("/")}`;
        expect(isUnderRoot(descendant, [root])).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it("a sibling formed by extending the root's final segment's name is never under it", () => {
    fc.assert(
      fc.property(rootArb, segmentArb, (root, suffix) => {
        const sibling = `${root}${suffix}`;
        expect(isUnderRoot(sibling, [root])).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it("a root's own parent is never under the root", () => {
    fc.assert(
      fc.property(rootArb, segmentArb, (parent, child) => {
        const root = `${parent}/${child}`;
        expect(isUnderRoot(parent, [root])).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it("matching any one of several roots is enough", () => {
    fc.assert(
      fc.property(
        fc.array(rootArb, { minLength: 1, maxLength: 5 }),
        fc.nat(),
        fc.array(segmentArb, { minLength: 0, maxLength: 3 }),
        (roots, pick, extra) => {
          const i = pick % roots.length;
          const target = (roots[i] as string) + (extra.length > 0 ? `/${extra.join("/")}` : "");
          expect(isUnderRoot(target, roots)).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("is false against an empty roots list, for any path", () => {
    fc.assert(
      fc.property(fc.string(), (path) => {
        expect(isUnderRoot(path, [])).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it("never throws and never mutates its arguments", () => {
    fc.assert(
      fc.property(fc.string(), fc.array(fc.string(), { maxLength: 6 }), (path, roots) => {
        const pathBefore = path;
        const rootsBefore = [...roots];
        expect(() => isUnderRoot(path, roots)).not.toThrow();
        expect(path).toBe(pathBefore);
        expect(roots).toEqual(rootsBefore);
      }),
      { numRuns: RUNS },
    );
  });
});

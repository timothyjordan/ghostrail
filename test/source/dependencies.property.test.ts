import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type BlockerRef, hasAllLabels, resolveBlockers } from "../../src/source/dependencies.js";

/**
 * Oracle: `specs/epic-dependencies.spec.md` ("Epics and dependencies", TJ-1638).
 * Invariants asserted, independent of any particular implementation:
 *
 *  P1 total     - resolveBlockers never throws, for any array of blockers.
 *  P2 all-done  - ready iff every blocker is done.
 *  P3 scope-veto - any incomplete out-of-scope blocker forces ready=false and
 *                 outOfScope=true, regardless of what else is in the list.
 *  P4 in-scope-only - when every incomplete blocker is in scope, the verdict is
 *                 "quietly not ready" (ready=false, outOfScope=false, no blockedBy).
 *  P5 subset    - hasAllLabels(labels, required) is exactly
 *                 required.every(name => labels.includes(name)).
 */

const blockerRef: fc.Arbitrary<BlockerRef> = fc.record({
  identifier: fc.string({ minLength: 1 }),
  done: fc.boolean(),
  inScope: fc.boolean(),
});

describe("resolveBlockers (property)", () => {
  it("P1 total: never throws for any array of blockers", () => {
    fc.assert(
      fc.property(fc.array(blockerRef), (blockers) => {
        expect(() => resolveBlockers(blockers)).not.toThrow();
      }),
    );
  });

  it("P2 all-done: ready is exactly 'every blocker is done'", () => {
    fc.assert(
      fc.property(fc.array(blockerRef), (blockers) => {
        const verdict = resolveBlockers(blockers);
        expect(verdict.ready).toBe(blockers.every((b) => b.done));
      }),
    );
  });

  it("P3 scope-veto: an incomplete out-of-scope blocker always makes the verdict blocked-out-of-scope", () => {
    fc.assert(
      fc.property(fc.array(blockerRef), fc.string({ minLength: 1 }), (blockers, outOfScopeId) => {
        const withVeto = [...blockers, { identifier: outOfScopeId, done: false, inScope: false }];
        const verdict = resolveBlockers(withVeto);
        expect(verdict.ready).toBe(false);
        expect(verdict.outOfScope).toBe(true);
        expect(verdict.blockedBy).toBeDefined();
      }),
    );
  });

  it("P4 in-scope-only: incomplete blockers that are all in scope never report out-of-scope", () => {
    fc.assert(
      fc.property(
        fc
          .array(
            blockerRef.map((b) => ({ ...b, inScope: true })),
            { minLength: 1 },
          )
          .filter((blockers) => blockers.some((b) => !b.done)),
        (blockers) => {
          const verdict = resolveBlockers(blockers);
          expect(verdict.ready).toBe(false);
          expect(verdict.outOfScope).toBe(false);
          expect(verdict.blockedBy).toBeUndefined();
        },
      ),
    );
  });

  it("P5 subset: hasAllLabels matches required.every(labels.includes)", () => {
    fc.assert(
      fc.property(fc.array(fc.string()), fc.array(fc.string()), (labels, required) => {
        expect(hasAllLabels(labels, required)).toBe(
          required.every((name) => labels.includes(name)),
        );
      }),
    );
  });
});

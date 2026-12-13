import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LEARN_RUN_KIND, TRIAGE_RUN_KIND, needsAction } from "../../src/store/index.js";

/**
 * Oracle: specs/review-needs-action.spec.md's state-by-kind table.
 *
 * `needsAction` decides which runs the dashboard's review page pages
 * through. Every claim here is drawn from the spec, not from reading
 * `needsAction`'s implementation.
 */

const RUN = { seed: 42, numRuns: 200 } as const;

const knownStateArb = fc.constantFrom(
  "done",
  "responded",
  "learned",
  "blocked",
  "failed",
  "noop",
  "skipped",
  "split",
);

const kindArb = fc.constantFrom(undefined, TRIAGE_RUN_KIND, LEARN_RUN_KIND);

/** A reference oracle built straight from the spec's table, independent of `needsAction`. */
function reference(state: string | undefined, kind: string | undefined): boolean {
  if (state === undefined) return false;
  if (state === "skipped") return false;
  if ((kind === TRIAGE_RUN_KIND || kind === LEARN_RUN_KIND) && state === "noop") return false;
  return true;
}

describe("needsAction: property — matches the spec's state-by-kind table", () => {
  it("agrees with an independent reference for any known state and kind", () => {
    fc.assert(
      fc.property(knownStateArb, kindArb, (state, kind) => {
        expect(needsAction({ state, kind })).toBe(reference(state, kind));
      }),
      RUN,
    );
  });

  it("is false for an in-progress row (no terminal state), whatever the kind or other fields", () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), (kind) => {
        expect(needsAction({ state: undefined, kind })).toBe(false);
      }),
      RUN,
    );
  });

  it("is false for a skipped row for any kind, known or not", () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), (kind) => {
        expect(needsAction({ state: "skipped", kind })).toBe(false);
      }),
      RUN,
    );
  });

  it("is true for a triage or learn row in any non-skipped, non-noop, non-in-progress state", () => {
    fc.assert(
      fc.property(
        knownStateArb.filter((s) => s !== "skipped" && s !== "noop"),
        fc.constantFrom(TRIAGE_RUN_KIND, LEARN_RUN_KIND),
        (state, kind) => {
          expect(needsAction({ state, kind })).toBe(true);
        },
      ),
      RUN,
    );
  });

  it("is true for a non-triage, non-learn row in any non-skipped, non-in-progress state, including noop", () => {
    fc.assert(
      fc.property(
        knownStateArb,
        fc.option(
          fc.string().filter((s) => s !== TRIAGE_RUN_KIND && s !== LEARN_RUN_KIND),
          { nil: undefined },
        ),
        (state, kind) => {
          fc.pre(state !== "skipped");
          expect(needsAction({ state, kind })).toBe(true);
        },
      ),
      RUN,
    );
  });
});

describe("needsAction: property — total and pure", () => {
  const anyStateArb = fc.option(fc.string(), { nil: undefined });
  const anyKindArb = fc.option(fc.string(), { nil: undefined });

  it("returns a boolean for any state/kind pair and never throws", () => {
    fc.assert(
      fc.property(anyStateArb, anyKindArb, (state, kind) => {
        let result: unknown;
        expect(() => {
          result = needsAction({ state, kind });
        }).not.toThrow();
        expect(typeof result).toBe("boolean");
      }),
      RUN,
    );
  });

  it("gives the same answer every time for the same input", () => {
    fc.assert(
      fc.property(anyStateArb, anyKindArb, (state, kind) => {
        const row = { state, kind };
        const first = needsAction(row);
        expect(needsAction(row)).toBe(first);
        expect(needsAction({ state, kind })).toBe(first);
      }),
      RUN,
    );
  });

  it("ignores fields on the row beyond state and kind", () => {
    fc.assert(
      fc.property(anyStateArb, anyKindArb, fc.string(), (state, kind, runId) => {
        expect(needsAction({ state, kind, runId } as never)).toBe(needsAction({ state, kind }));
      }),
      RUN,
    );
  });
});

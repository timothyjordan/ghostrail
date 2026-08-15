import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { resolveEditor } from "../../src/secrets/editor.js";

/**
 * Property tests for `resolveEditor`.
 *
 * Oracle: the spec for `src/secrets/editor.ts` alone.
 *
 *   - Prefers `VISUAL`, then `EDITOR`.
 *   - Splits the chosen value on whitespace so `code -w` works, and drops empty
 *     segments.
 *   - A variable that is unset, empty, or only whitespace does not count as
 *     chosen, so an empty `VISUAL` falls through to `EDITOR`.
 *   - Returns `undefined` only when neither variable yields a non-empty
 *     segment.
 *
 * Nothing here was derived from the implementation.
 */

type Env = Record<string, string | undefined>;

/** Sentinel for "the key is not present in the env object at all". */
const ABSENT = Symbol("absent");
type Slot = string | undefined | typeof ABSENT;

function withVar(env: Env, key: string, slot: Slot): Env {
  if (slot === ABSENT) {
    const copy: Env = { ...env };
    delete copy[key];
    return copy;
  }
  return { ...env, [key]: slot };
}

/** Characters that may appear inside a single argv token: never whitespace. */
const TOKEN_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./=+:@,~'\"\\!$%^&*()[]{}<>?|;#".split(
    "",
  );

/** A non-empty argv token containing no whitespace. */
const token = fc
  .array(fc.constantFrom(...TOKEN_CHARS), { minLength: 1, maxLength: 12 })
  .map((chars) => chars.join(""));

/** One or more whitespace characters (spaces and tabs), varying length. */
const separator = fc
  .array(fc.constantFrom(" ", "\t"), { minLength: 1, maxLength: 4 })
  .map((chars) => chars.join(""));

/** Zero or more whitespace characters, for leading/trailing padding. */
const padding = fc
  .array(fc.constantFrom(" ", "\t"), { minLength: 0, maxLength: 4 })
  .map((chars) => chars.join(""));

/** A whitespace-only, non-empty string. */
const whitespaceOnly = separator;

/**
 * A value that must not be chosen: unset (key absent), present-but-undefined,
 * empty, or whitespace-only.
 */
const unusableSlot: fc.Arbitrary<Slot> = fc.oneof(
  fc.constant(ABSENT as Slot),
  fc.constant(undefined as Slot),
  fc.constant("" as Slot),
  whitespaceOnly as fc.Arbitrary<Slot>,
);

/**
 * A usable value: a non-empty list of whitespace-free tokens joined by
 * arbitrary whitespace, with arbitrary leading and trailing whitespace.
 */
const usableValue = fc.array(token, { minLength: 1, maxLength: 5 }).chain((tokens) =>
  fc
    .tuple(
      padding,
      fc.array(separator, {
        minLength: tokens.length - 1,
        maxLength: tokens.length - 1,
      }),
      padding,
    )
    .map(([lead, seps, trail]) => ({
      tokens,
      value: lead + tokens.map((t, i) => (i === 0 ? t : seps[i - 1] + t)).join("") + trail,
    })),
);

/** Any value at all, including whitespace-heavy junk. */
const arbitrarySlot: fc.Arbitrary<Slot> = fc.oneof(
  unusableSlot,
  usableValue.map((u) => u.value as Slot),
  fc
    .array(fc.constantFrom(...TOKEN_CHARS, " ", "\t", "\n", "\r", "\f", "\v"), {
      minLength: 0,
      maxLength: 20,
    })
    .map((chars) => chars.join("") as Slot),
);

/** Env keys that are neither VISUAL nor EDITOR. */
const unrelatedKey = fc
  .string({ minLength: 1, maxLength: 10 })
  .filter((k) => k !== "VISUAL" && k !== "EDITOR");

const unrelatedEnv = fc.dictionary(
  unrelatedKey,
  fc.oneof(fc.string(), fc.constant(undefined as string | undefined)),
  { maxKeys: 5 },
);

function buildEnv(base: Env, visual: Slot, editor: Slot): Env {
  return withVar(withVar(base, "VISUAL", visual), "EDITOR", editor);
}

describe("resolveEditor (property)", () => {
  it("returns undefined or a non-empty argv of non-empty whitespace-free segments", () => {
    fc.assert(
      fc.property(unrelatedEnv, arbitrarySlot, arbitrarySlot, (base, visual, editor) => {
        const result = resolveEditor(buildEnv(base, visual, editor));

        if (result === undefined) return;

        expect(Array.isArray(result)).toBe(true);
        expect(result.length).toBeGreaterThan(0);
        for (const segment of result) {
          expect(typeof segment).toBe("string");
          // Non-empty: empty segments are dropped.
          expect(segment.length).toBeGreaterThan(0);
          // The value was split on whitespace, so no segment can contain any.
          expect(segment).toMatch(/^\S+$/u);
        }
      }),
    );
  });

  it("round-trips a whitespace-joined token list held in VISUAL", () => {
    fc.assert(
      fc.property(unrelatedEnv, usableValue, (base, visual) => {
        const env = withVar(withVar(base, "EDITOR", ABSENT), "VISUAL", visual.value);

        expect(resolveEditor(env)).toEqual(visual.tokens);
      }),
    );
  });

  it("round-trips EDITOR when VISUAL is unset, empty, or whitespace-only", () => {
    fc.assert(
      fc.property(unrelatedEnv, unusableSlot, usableValue, (base, visual, editor) => {
        const env = buildEnv(base, visual, editor.value);

        expect(resolveEditor(env)).toEqual(editor.tokens);
      }),
    );
  });

  it("ignores unrelated env keys: adding them never changes the result", () => {
    fc.assert(
      fc.property(
        unrelatedEnv,
        unrelatedEnv,
        arbitrarySlot,
        arbitrarySlot,
        (base, extra, visual, editor) => {
          const env = buildEnv(base, visual, editor);
          const augmented = buildEnv({ ...base, ...extra }, visual, editor);

          expect(resolveEditor(augmented)).toEqual(resolveEditor(env));
        },
      ),
    );
  });

  it("always prefers VISUAL when both variables hold usable values", () => {
    fc.assert(
      fc.property(unrelatedEnv, usableValue, usableValue, (base, visual, editor) => {
        const env = buildEnv(base, visual.value, editor.value);

        expect(resolveEditor(env)).toEqual(visual.tokens);
        // And the EDITOR value is irrelevant: dropping it changes nothing.
        expect(resolveEditor(withVar(env, "EDITOR", ABSENT))).toEqual(visual.tokens);
      }),
    );
  });

  it("returns undefined whenever neither variable is usable", () => {
    fc.assert(
      fc.property(unrelatedEnv, unusableSlot, unusableSlot, (base, visual, editor) => {
        expect(resolveEditor(buildEnv(base, visual, editor))).toBeUndefined();
      }),
    );
  });
});

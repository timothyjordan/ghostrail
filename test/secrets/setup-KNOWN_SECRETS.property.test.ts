import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  KNOWN_SECRETS,
  appendPlaceholders,
  mentionedKeys,
  missingSecrets,
  renderFile,
} from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Property tests for `KNOWN_SECRETS`.
 *
 * Oracle: the secrets-setup spec (TJ-1504) only. `KNOWN_SECRETS` is a constant,
 * so every property here quantifies over its entries (and over subsets of them)
 * and over the way those entries flow through `mentionedKeys`,
 * `missingSecrets`, `renderFile`, and `appendPlaceholders`.
 */

type Spec = (typeof KNOWN_SECRETS)[number];

const ENTRIES: readonly Spec[] = KNOWN_SECRETS;
const KEY_SET = new Set(ENTRIES.map((s) => s.key));

/** Spec: "Every `key` is a plausible environment variable name". */
const KEY_SHAPE = /^[A-Z][A-Z0-9_]*$/;

/** An entry drawn from the real list, never an invented credential name. */
const entryArb = (): fc.Arbitrary<Spec> => fc.constantFrom(...ENTRIES);

/** A subset of the real list; `fc.subarray` preserves `KNOWN_SECRETS` order. */
const subsetArb = (): fc.Arbitrary<Spec[]> => fc.subarray([...ENTRIES]);

const complementOf = (subset: readonly Spec[]): Spec[] =>
  ENTRIES.filter((s) => !subset.includes(s));

/**
 * Values are never inspected by `mentionedKeys` per the spec, so they are
 * arbitrary single-line text. None contain a newline.
 */
const valueArb = (): fc.Arbitrary<string> =>
  fc.constantFrom(
    "",
    "x",
    "ghp_abcdef1234567890",
    "sk-test-0001",
    "a value with spaces",
    'quoted "v"',
    "eq=inside",
    "#hash",
  );

/**
 * Line shapes the spec says count as a mention: live assignment, live
 * `export`, and commented placeholders, with whitespace around the line and
 * around the key.
 */
const MENTION_FORMS: ReadonlyArray<(key: string, value: string) => string> = [
  (k, v) => `${k}=${v}`,
  (k, v) => `export ${k}=${v}`,
  (k, v) => `  ${k} =${v}  `,
  (k) => `# ${k}=`,
  (k) => `#${k}=`,
  (k) => `#   export ${k}=`,
  (k) => `   # ${k} =   `,
];

/**
 * Lines the spec says are not mentions of any known secret: blank lines, prose
 * comments with no `=`, empty-key lines, and keys ghostrail does not read.
 */
const NOISE_LINES: readonly string[] = [
  "",
  "   ",
  "# just a note about how this file works",
  "# no equals sign anywhere on this line",
  "=orphan",
  "  =  ",
  ...["GHOSTRAIL_NOT_A_REAL_SECRET_ONE", "GHOSTRAIL_NOT_A_REAL_SECRET_TWO"]
    .filter((k) => !KEY_SET.has(k))
    .flatMap((k) => [`${k}=some-value`, `# ${k}=`]),
];

/**
 * A secrets-file-ish document that mentions exactly `subset`, mentions no key
 * of the complement (prose that merely names a complement key does not count),
 * and is peppered with noise the spec says must be ignored.
 */
const documentArb = (): fc.Arbitrary<{
  subset: Spec[];
  complement: Spec[];
  content: string;
}> =>
  subsetArb().chain((subset) => {
    const complement = complementOf(subset);
    return fc
      .record({
        forms: fc.array(fc.integer({ min: 0, max: MENTION_FORMS.length - 1 }), {
          minLength: subset.length,
          maxLength: subset.length,
        }),
        values: fc.array(valueArb(), {
          minLength: subset.length,
          maxLength: subset.length,
        }),
        prose: fc.array(fc.boolean(), {
          minLength: complement.length,
          maxLength: complement.length,
        }),
        noise: fc.array(fc.constantFrom(...NOISE_LINES), { maxLength: 6 }),
        trailingNewline: fc.boolean(),
      })
      .chain(({ forms, values, prose, noise, trailingNewline }) => {
        const lines: string[] = [
          ...subset.map((s, i) => at(MENTION_FORMS, at(forms, i))(s.key, at(values, i))),
          ...complement
            .filter((_, i) => prose[i])
            .map((s) => `# set ${s.key} before running ghostrail`),
          ...noise,
        ];
        const ordered =
          lines.length === 0
            ? fc.constant<string[]>([])
            : fc.shuffledSubarray(lines, {
                minLength: lines.length,
                maxLength: lines.length,
              });
        return ordered.map((shuffled) => ({
          subset,
          complement,
          content: shuffled.join("\n") + (trailingNewline ? "\n" : ""),
        }));
      });
  });

describe("KNOWN_SECRETS", () => {
  it("is non-empty", () => {
    // Spec: one entry per name in DEFAULT_FORWARD_ENV, which is what a
    // container run forwards. A run that forwards nothing is not a thing.
    expect(Array.isArray(KNOWN_SECRETS)).toBe(true);
    expect(KNOWN_SECRETS.length).toBeGreaterThan(0);
  });

  it("property: every key is a plausible environment variable name", () => {
    fc.assert(
      fc.property(entryArb(), (entry) => {
        expect(entry.key).toMatch(KEY_SHAPE);
      }),
    );
  });

  it("property: every description is non-empty and single-line", () => {
    fc.assert(
      fc.property(entryArb(), (entry) => {
        expect(typeof entry.description).toBe("string");
        expect(entry.description.length).toBeGreaterThan(0);
        expect(entry.description.includes("\n")).toBe(false);
      }),
    );
  });

  it("property: no key appears twice (one entry per forwarded name)", () => {
    fc.assert(
      fc.property(entryArb(), (entry) => {
        const matches = ENTRIES.filter((s) => s.key === entry.key);
        expect(matches).toHaveLength(1);
      }),
    );
  });

  it("property: mentionedKeys finds a key rendered on its own", () => {
    fc.assert(
      fc.property(entryArb(), (entry) => {
        const mentioned = mentionedKeys(renderFile([entry]));
        expect(mentioned.has(entry.key)).toBe(true);
      }),
    );
  });

  it("property: mentionedKeys of a live assignment is exactly that key, whatever the value", () => {
    fc.assert(
      fc.property(entryArb(), valueArb(), (entry, value) => {
        // The value is "irrelevant and is never inspected or returned".
        const mentioned = mentionedKeys(`${entry.key}=${value}`);
        expect([...mentioned]).toEqual([entry.key]);
      }),
    );
  });

  it("property: renderFile of any subset of entries adds no live variable", () => {
    fc.assert(
      fc.property(subsetArb(), (subset) => {
        const content = renderFile(subset);
        for (const line of content.split("\n")) {
          if (line.trim() === "") continue;
          expect(line.trim().startsWith("#")).toBe(true);
        }
        // "Ends with exactly one trailing newline."
        expect(content.endsWith("\n")).toBe(true);
        expect(content.endsWith("\n\n")).toBe(false);
      }),
    );
  });

  it("property: renderFile of a subset mentions exactly that subset", () => {
    fc.assert(
      fc.property(subsetArb(), (subset) => {
        const mentioned = mentionedKeys(renderFile(subset));
        for (const s of subset) expect(mentioned.has(s.key)).toBe(true);
        for (const s of complementOf(subset)) {
          expect(mentioned.has(s.key)).toBe(false);
        }
      }),
    );
  });

  it("property: missingSecrets of a rendered subset is exactly the complement, in order", () => {
    fc.assert(
      fc.property(subsetArb(), (subset) => {
        const complement = complementOf(subset);
        const result = missingSecrets(renderFile(subset));
        expect(result.map((s) => s.key)).toEqual(complement.map((s) => s.key));
        expect(result).toEqual(complement);
      }),
    );
  });

  it("property: missingSecrets of any document mentioning a subset is exactly the complement, in KNOWN_SECRETS order", () => {
    fc.assert(
      fc.property(documentArb(), ({ complement, content }) => {
        const result = missingSecrets(content);
        expect(result.map((s) => s.key)).toEqual(complement.map((s) => s.key));
        expect(result).toEqual(complement);
        // Unknown keys never appear in the result.
        for (const s of result) expect(KEY_SET.has(s.key)).toBe(true);
      }),
    );
  });

  it("property: mentionedKeys of such a document covers the subset, excludes the complement and the empty key", () => {
    fc.assert(
      fc.property(documentArb(), ({ subset, complement, content }) => {
        const mentioned = mentionedKeys(content);
        for (const s of subset) expect(mentioned.has(s.key)).toBe(true);
        // Prose that names a key without `=` is not a mention.
        for (const s of complement) expect(mentioned.has(s.key)).toBe(false);
        expect(mentioned.has("")).toBe(false);
      }),
    );
  });

  it("property: missingSecrets(undefined) is every entry, in KNOWN_SECRETS order", () => {
    fc.assert(
      fc.property(fc.constant(undefined), (nothing) => {
        const result = missingSecrets(nothing);
        expect(result.map((s) => s.key)).toEqual(ENTRIES.map((s) => s.key));
        expect(result).toEqual([...ENTRIES]);
      }),
    );
  });

  it("property: topping a document up with its missing secrets leaves nothing missing", () => {
    fc.assert(
      fc.property(documentArb(), ({ content }) => {
        const toppedUp = appendPlaceholders(content, missingSecrets(content));
        expect(missingSecrets(toppedUp)).toEqual([]);
        // Running the command twice in a row adds nothing the second time.
        const again = appendPlaceholders(toppedUp, missingSecrets(toppedUp));
        expect(again).toBe(toppedUp);
      }),
    );
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, missingSecrets } from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Property tests for `missingSecrets`, written from the spec for
 * `src/secrets/setup.ts` (TJ-1504) alone.
 *
 * Contract under test:
 *   - `missingSecrets(undefined)` returns all of `KNOWN_SECRETS`, in
 *     `KNOWN_SECRETS` order.
 *   - Otherwise it returns the `KNOWN_SECRETS` entries whose key is not in
 *     `mentionedKeys(content)`, preserving `KNOWN_SECRETS` order.
 *   - Empty array when every known secret is mentioned.
 *   - Unknown keys in the file are ignored.
 *
 * A "mention" (from the `mentionedKeys` section of the same spec) is a line
 * that, after ignoring surrounding whitespace, an optional leading `#`, and an
 * optional `export`, carries a non-empty key followed by `=`. Both live
 * assignments and commented placeholders count. A line with no `=` is prose and
 * is not a mention.
 */

const KNOWN_KEYS: readonly string[] = KNOWN_SECRETS.map((spec) => spec.key);
const KNOWN_KEY_SET = new Set(KNOWN_KEYS);

/** `KNOWN_SECRETS` restricted to the keys not in `mentioned`, in order. */
function expectedMissing(mentioned: Iterable<string>): typeof KNOWN_SECRETS {
  const seen = new Set(mentioned);
  return KNOWN_SECRETS.filter((spec) => !seen.has(spec.key));
}

const VALUE_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789_./-".split("");
const PROSE_CHARS = "abcdefghijklmnopqrstuvwxyz ".split("");
const KEY_TAIL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split("");
const UPPER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const SPACE_CHARS = [" ", "\t"];

/** Arbitrary string built from a fixed safe alphabet (never contains `=`). */
function fromChars(chars: readonly string[], maxLength: number) {
  return fc.array(fc.constantFrom(...chars), { maxLength }).map((cs) => cs.join(""));
}

const valueArb = fromChars(VALUE_CHARS, 12);
const padArb = fc.array(fc.constantFrom(...SPACE_CHARS), { maxLength: 3 }).map((cs) => cs.join(""));

/**
 * The ways the spec says a key can be mentioned: live assignment, live
 * `export`, and commented placeholders (`# KEY=`, `#KEY=`, `#   export KEY=`),
 * with surrounding whitespace ignored.
 */
const mentionLineArb = (key: string) =>
  fc
    .tuple(fc.integer({ min: 0, max: 6 }), valueArb, padArb, padArb, padArb)
    .map(([form, value, lead, trail, inner]) => {
      switch (form) {
        case 0:
          return `${key}=${value}`;
        case 1:
          return `${lead}${key}${inner}=${value}${trail}`;
        case 2:
          return `${lead}export ${key}=${value}`;
        case 3:
          return `# ${key}=`;
        case 4:
          return `#${key}=`;
        case 5:
          return `#   export ${key}=`;
        default:
          return `${lead}#${inner}${key}=${value}${trail}`;
      }
    });

/** Prose and blank lines: no `=` anywhere, so never a mention. */
const proseLineArb = fc.oneof(
  fc.constant(""),
  padArb,
  fromChars(PROSE_CHARS, 30),
  fromChars(PROSE_CHARS, 24).map((s) => `# ${s}`),
  // A prose comment that names a known key but carries no `=`.
  fc
    .tuple(fc.constantFrom(...KNOWN_KEYS), fromChars(PROSE_CHARS, 12))
    .map(([key, tail]) => `# set ${key} before running ${tail}`),
);

/** Environment-variable-shaped names that are not known secrets. */
const unknownKeyArb = fc
  .oneof(
    fc
      .tuple(
        fc.constantFrom(...UPPER_CHARS),
        fc.array(fc.constantFrom(...KEY_TAIL_CHARS), { maxLength: 10 }),
      )
      .map(([head, tail]) => head + tail.join("")),
    fc.constantFrom(...KNOWN_KEYS).map((key) => `${key}_EXTRA`),
    fc.constantFrom(...KNOWN_KEYS).map((key) => `XTRA_${key}`),
  )
  .filter((key) => !KNOWN_KEY_SET.has(key));

const unknownLineArb = unknownKeyArb.chain((key) => mentionLineArb(key));

/** Any line at all: a known mention, an unknown mention, or prose. */
const anyLineArb = fc.oneof(
  fc.constantFrom(...KNOWN_KEYS).chain((key) => mentionLineArb(key)),
  unknownLineArb,
  proseLineArb,
);

const anyContentArb = fc.array(anyLineArb, { maxLength: 30 }).map((lines) => lines.join("\n"));

/** A subset of the known keys (in `KNOWN_SECRETS` order) plus content mentioning exactly it. */
const subsetContentArb = fc.subarray([...KNOWN_KEYS]).chain((subset) =>
  fc
    .tuple(
      fc.constant(subset),
      fc.tuple(...subset.map((key) => mentionLineArb(key))),
      fc.array(proseLineArb, { maxLength: 6 }),
    )
    .map(([keys, mentionLines, prose]) => ({
      keys,
      content: [...prose, ...mentionLines].join("\n"),
    })),
);

/** Shuffle the lines of a content block without changing the multiset of lines. */
const shuffledLinesArb = fc.array(anyLineArb, { maxLength: 25 }).chain((lines) =>
  fc.array(fc.integer(), { minLength: lines.length, maxLength: lines.length }).map((order) => ({
    lines,
    shuffled: lines
      .map((line, i) => [line, at(order, i), i] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2])
      .map(([line]) => line),
  })),
);

const keysOf = (specs: readonly { key: string }[]) => specs.map((s) => s.key);

describe("missingSecrets (property)", () => {
  it("always returns a subsequence of KNOWN_SECRETS (subset, original order, no duplicates)", () => {
    fc.assert(
      fc.property(fc.option(anyContentArb, { nil: undefined }), (content) => {
        const result = missingSecrets(content);
        const resultKeys = keysOf(result);

        // Subset of the known keys.
        for (const key of resultKeys) {
          expect(KNOWN_KEY_SET.has(key)).toBe(true);
        }
        // No duplicates.
        expect(new Set(resultKeys).size).toBe(resultKeys.length);
        // Same relative order as KNOWN_SECRETS.
        expect(resultKeys).toEqual(KNOWN_KEYS.filter((key) => resultKeys.includes(key)));
        // The entries themselves are the KNOWN_SECRETS entries.
        expect(result).toEqual(expectedMissing(KNOWN_KEYS.filter((k) => !resultKeys.includes(k))));
      }),
    );
  });

  it("returns exactly the complement of the known keys the content mentions", () => {
    fc.assert(
      fc.property(subsetContentArb, ({ keys, content }) => {
        expect(missingSecrets(content)).toEqual(expectedMissing(keys));
      }),
    );
  });

  it("returns an empty array when every known secret is mentioned", () => {
    fc.assert(
      fc.property(
        fc.tuple(...KNOWN_KEYS.map((key) => mentionLineArb(key))),
        fc.array(proseLineArb, { maxLength: 6 }),
        (mentionLines, prose) => {
          const content = [...prose, ...mentionLines].join("\n");
          expect(missingSecrets(content)).toEqual([]);
        },
      ),
    );
  });

  it("returns all of KNOWN_SECRETS, in order, when nothing is mentioned (including undefined content)", () => {
    const nothingMentionedArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(""),
      fc.array(proseLineArb, { maxLength: 20 }).map((lines) => lines.join("\n")),
    );

    fc.assert(
      fc.property(nothingMentionedArb, (content) => {
        expect(missingSecrets(content)).toEqual([...KNOWN_SECRETS]);
      }),
    );
  });

  it("ignores lines that mention only unknown keys, wherever they appear", () => {
    fc.assert(
      fc.property(
        anyContentArb,
        fc.array(unknownLineArb, { minLength: 1, maxLength: 8 }),
        (content, unknownLines) => {
          const baseline = missingSecrets(content);
          const appended = [content, ...unknownLines].join("\n");
          const prepended = [...unknownLines, content].join("\n");

          expect(missingSecrets(appended)).toEqual(baseline);
          expect(missingSecrets(prepended)).toEqual(baseline);
          // Unknown keys never appear in the result.
          expect(keysOf(missingSecrets(appended)).every((key) => KNOWN_KEY_SET.has(key))).toBe(
            true,
          );
        },
      ),
    );
  });

  it("ignores added prose and blank lines, including comments that name a key without `=`", () => {
    fc.assert(
      fc.property(
        anyContentArb,
        fc.array(proseLineArb, { minLength: 1, maxLength: 10 }),
        (content, prose) => {
          const baseline = missingSecrets(content);

          expect(missingSecrets([content, ...prose].join("\n"))).toEqual(baseline);
          expect(missingSecrets([...prose, content].join("\n"))).toEqual(baseline);
        },
      ),
    );
  });

  it("is stable under reordering of the file's lines", () => {
    fc.assert(
      fc.property(shuffledLinesArb, ({ lines, shuffled }) => {
        expect(missingSecrets(shuffled.join("\n"))).toEqual(missingSecrets(lines.join("\n")));
      }),
    );
  });

  it("is unchanged by duplicating lines and is deterministic across calls", () => {
    fc.assert(
      fc.property(fc.array(anyLineArb, { maxLength: 20 }), (lines) => {
        const content = lines.join("\n");
        const first = missingSecrets(content);

        expect(missingSecrets(content)).toEqual(first);
        expect(missingSecrets([...lines, ...lines].join("\n"))).toEqual(first);
      }),
    );
  });

  it("only ever shrinks as mentions are added (monotonic)", () => {
    fc.assert(
      fc.property(
        anyContentArb,
        fc.array(
          fc.constantFrom(...KNOWN_KEYS).chain((key) => mentionLineArb(key)),
          { maxLength: 8 },
        ),
        (content, extraMentions) => {
          const before = keysOf(missingSecrets(content));
          const after = keysOf(missingSecrets([content, ...extraMentions].join("\n")));

          // `after` is a subsequence of `before`: adding mentions can only remove entries.
          expect(after).toEqual(before.filter((key) => after.includes(key)));
        },
      ),
    );
  });

  it("returns well-formed specs: variable-name keys and non-empty single-line descriptions", () => {
    fc.assert(
      fc.property(fc.option(anyContentArb, { nil: undefined }), (content) => {
        for (const spec of missingSecrets(content)) {
          expect(spec.key).toMatch(/^[A-Z][A-Z0-9_]*$/);
          expect(spec.description.length).toBeGreaterThan(0);
          expect(spec.description).not.toContain("\n");
        }
      }),
    );
  });

  it("never mutates KNOWN_SECRETS", () => {
    const snapshot = JSON.parse(JSON.stringify(KNOWN_SECRETS));

    fc.assert(
      fc.property(fc.option(anyContentArb, { nil: undefined }), (content) => {
        missingSecrets(content);
        expect(JSON.parse(JSON.stringify(KNOWN_SECRETS))).toEqual(snapshot);
      }),
    );
  });
});

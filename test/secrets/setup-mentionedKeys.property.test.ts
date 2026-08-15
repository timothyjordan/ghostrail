import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, mentionedKeys, missingSecrets } from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Property tests for `mentionedKeys`, written from the secrets-setup spec only.
 *
 * Spec claims encoded here (verbatim intent):
 *  - A live assignment counts: `GH_TOKEN=x` yields `GH_TOKEN`.
 *  - A commented placeholder counts: `# GH_TOKEN=`, `#GH_TOKEN=`, and
 *    `#   export GH_TOKEN=` all yield `GH_TOKEN`.
 *  - A live `export GH_TOKEN=x` counts.
 *  - Leading/trailing whitespace around the line and around the key is ignored.
 *  - A key with no `=` on the line does not count (prose is not a mention).
 *  - A line whose key is empty does not count.
 *  - The value is irrelevant and is never inspected or returned.
 *  - Returns an empty set for empty content.
 */

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const KEY_TAIL = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split("");

/** A plausible environment variable name. */
const keyArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom(...UPPER),
    fc.string({
      unit: fc.constantFrom(...KEY_TAIL),
      minLength: 0,
      maxLength: 12,
    }),
  )
  .map(([head, tail]) => head + tail);

/** Distinct keys, so a set comparison is a faithful comparison. */
const distinctKeysArb = (min = 1, max = 6): fc.Arbitrary<string[]> =>
  fc.uniqueArray(keyArb, { minLength: min, maxLength: max });

/** Horizontal whitespace only: never a line break. */
const wsArb = fc.string({
  unit: fc.constantFrom(" ", "\t"),
  minLength: 0,
  maxLength: 3,
});
const ws1Arb = fc.string({
  unit: fc.constantFrom(" ", "\t"),
  minLength: 1,
  maxLength: 3,
});

/** Ordinary dotenv-ish values. No `=` and no `#`, so the line is unambiguous. */
const VALUE_CHARS = "abcdefghijkmnopqrstuvwxyz0123456789-_./:@+ \"'".split("");
const valueArb = fc.string({
  unit: fc.constantFrom(...VALUE_CHARS),
  minLength: 0,
  maxLength: 18,
});

/** Values that are themselves awkward: they contain `=` or `#`. */
const trickyValueArb = fc.oneof(
  valueArb,
  fc.tuple(valueArb, valueArb).map(([a, b]) => `${a}=${b}`),
  fc.tuple(valueArb, valueArb).map(([a, b]) => `${a}#${b}`),
  fc.constantFrom("", " ", '"quoted value"', "ghp_abc=def", "#notacomment"),
);

const PROSE_WORDS = [
  "set",
  "before",
  "running",
  "see",
  "the",
  "docs",
  "token",
  "required",
  "optional",
  "note:",
  "TODO",
  "(no",
  "value",
  "here)",
];

interface Line {
  /** The rendered text of the line, without a trailing newline. */
  text: string;
  /** The key this line mentions, or null when it mentions nothing. */
  key: string | null;
}

/** `KEY=value`, optionally `export`-prefixed and whitespace padded. */
const liveLineArb = (key: string, values: fc.Arbitrary<string> = valueArb): fc.Arbitrary<Line> =>
  fc
    .record({
      pre: wsArb,
      exported: fc.boolean(),
      afterExport: ws1Arb,
      beforeEq: wsArb,
      afterEq: wsArb,
      value: values,
    })
    .map(({ pre, exported, afterExport, beforeEq, afterEq, value }) => ({
      text: `${pre}${exported ? `export${afterExport}` : ""}${key}${beforeEq}=${afterEq}${value}`,
      key,
    }));

/** `# KEY=`, `#KEY=`, `#   export KEY=` and friends. */
const commentedLineArb = (
  key: string,
  values: fc.Arbitrary<string> = valueArb,
): fc.Arbitrary<Line> =>
  fc
    .record({
      pre: wsArb,
      afterHash: wsArb,
      exported: fc.boolean(),
      afterExport: ws1Arb,
      beforeEq: wsArb,
      afterEq: wsArb,
      value: fc.oneof(fc.constant(""), values),
    })
    .map(({ pre, afterHash, exported, afterExport, beforeEq, afterEq, value }) => ({
      text: `${pre}#${afterHash}${exported ? `export${afterExport}` : ""}${key}${beforeEq}=${afterEq}${value}`,
      key,
    }));

const mentionLineArb = (key: string, values: fc.Arbitrary<string> = valueArb): fc.Arbitrary<Line> =>
  fc.oneof(liveLineArb(key, values), commentedLineArb(key, values));

/** A line with no `=` anywhere: prose, possibly naming a variable. */
const proseLineArb = (namableKeys: readonly string[]): fc.Arbitrary<Line> =>
  fc
    .record({
      pre: wsArb,
      hash: fc.boolean(),
      afterHash: wsArb,
      words: fc.array(
        fc.oneof(
          fc.constantFrom(...PROSE_WORDS),
          namableKeys.length > 0
            ? fc.constantFrom(...namableKeys)
            : fc.constantFrom(...PROSE_WORDS),
        ),
        { minLength: 1, maxLength: 6 },
      ),
      post: wsArb,
    })
    .map(({ pre, hash, afterHash, words, post }) => ({
      text: `${pre}${hash ? `#${afterHash}` : ""}${words.join(" ")}${post}`,
      key: null,
    }));

/** A blank or whitespace-only line. */
const blankLineArb: fc.Arbitrary<Line> = wsArb.map((text) => ({
  text,
  key: null,
}));

/** A line whose key is empty: `=v`, `# =v`, `#=`. */
const emptyKeyLineArb: fc.Arbitrary<Line> = fc
  .record({
    pre: wsArb,
    hash: fc.boolean(),
    afterHash: wsArb,
    beforeEq: wsArb,
    value: valueArb,
  })
  .map(({ pre, hash, afterHash, beforeEq, value }) => ({
    text: `${pre}${hash ? `#${afterHash}` : ""}${beforeEq}=${value}`,
    key: null,
  }));

/**
 * Realistic dotenv-ish content: a mix of mentions, prose, and blank lines.
 * `keys` is exactly the set of keys the content mentions.
 */
const fileArb = (
  values: fc.Arbitrary<string> = valueArb,
): fc.Arbitrary<{ content: string; keys: string[] }> =>
  distinctKeysArb(0, 6).chain((keys) =>
    fc
      .tuple(
        fc.array(fc.oneof(proseLineArb(keys), blankLineArb, emptyKeyLineArb), {
          minLength: 0,
          maxLength: 8,
        }),
        fc.tuple(...keys.map((key) => mentionLineArb(key, values))),
        fc.boolean(),
      )
      .chain(([noise, mentions, trailingNewline]) =>
        fc
          .shuffledSubarray([...noise, ...mentions], {
            minLength: noise.length + mentions.length,
            maxLength: noise.length + mentions.length,
          })
          .map((lines) => ({
            content: lines.map((line) => line.text).join("\n") + (trailingNewline ? "\n" : ""),
            keys,
          })),
      ),
  );

/** Arbitrary junk: the function must survive anything. */
const junkArb = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc.array(fc.string(), { maxLength: 8 }).map((parts) => parts.join("\n")),
  fc.constantFrom("", "\n", "\n\n\n", "=", "==", "#", "# ", "   ", "\t=\t"),
);

const sorted = (keys: Iterable<string>): string[] => [...keys].sort();

describe("mentionedKeys (property)", () => {
  it("P1: is total over any content, returning a Set of single-line names", () => {
    fc.assert(
      fc.property(junkArb, (content) => {
        const result = mentionedKeys(content);
        expect(result).toBeInstanceOf(Set);
        for (const name of result) {
          expect(typeof name).toBe("string");
          // A mention is read off a single line, so a name can never span one.
          expect(name).not.toContain("\n");
        }
      }),
    );
  });

  it("P2: is deterministic, so parsing the same content twice agrees", () => {
    fc.assert(
      fc.property(junkArb, (content) => {
        expect(sorted(mentionedKeys(content))).toEqual(sorted(mentionedKeys(content)));
      }),
    );
  });

  it("P3: is invariant under duplicating the content (set semantics)", () => {
    fc.assert(
      fc.property(fileArb(), ({ content }) => {
        const once = sorted(mentionedKeys(content));
        const twice = sorted(mentionedKeys(`${content}\n${content}`));
        expect(twice).toEqual(once);
      }),
    );
  });

  it("P4: returns an empty set for empty and whitespace-only content", () => {
    expect([...mentionedKeys("")]).toEqual([]);
    fc.assert(
      fc.property(fc.array(wsArb, { minLength: 1, maxLength: 6 }), (blankLines) => {
        // No line carries an `=`, so nothing on any of them is a mention.
        expect([...mentionedKeys(blankLines.join("\n"))]).toEqual([]);
      }),
    );
  });

  it("P5: always finds a live assignment for a generated key", () => {
    fc.assert(
      fc.property(
        keyArb,
        fc.array(fc.oneof(proseLineArb([]), blankLineArb), { maxLength: 4 }),
        fc.array(fc.oneof(proseLineArb([]), blankLineArb), { maxLength: 4 }),
        valueArb,
        fc.boolean(),
        fc.tuple(wsArb, ws1Arb, wsArb, wsArb),
        (key, before, after, value, exported, [pre, gap, beforeEq, afterEq]) => {
          const line = `${pre}${exported ? `export${gap}` : ""}${key}${beforeEq}=${afterEq}${value}`;
          const content = [...before.map((l) => l.text), line, ...after.map((l) => l.text)].join(
            "\n",
          );
          expect(mentionedKeys(content).has(key)).toBe(true);
        },
      ),
    );
  });

  it("P6: always finds a commented placeholder for a generated key", () => {
    fc.assert(
      fc.property(
        keyArb,
        fc.array(fc.oneof(proseLineArb([]), blankLineArb), { maxLength: 4 }),
        fc.oneof(fc.constant(""), valueArb),
        fc.boolean(),
        fc.tuple(wsArb, wsArb, ws1Arb, wsArb),
        (key, noise, value, exported, [pre, afterHash, gap, beforeEq]) => {
          const line = `${pre}#${afterHash}${exported ? `export${gap}` : ""}${key}${beforeEq}=${value}`;
          const content = [...noise.map((l) => l.text), line].join("\n");
          expect(mentionedKeys(content).has(key)).toBe(true);
        },
      ),
    );
  });

  it("P7: never counts prose that names a variable without an `=`", () => {
    fc.assert(
      fc.property(
        distinctKeysArb(1, 5).chain((keys) =>
          fc
            .array(proseLineArb(keys), { minLength: 1, maxLength: 8 })
            .map((lines) => ({ keys, lines })),
        ),
        fc.boolean(),
        ({ keys, lines }, trailingNewline) => {
          const content = lines.map((l) => l.text).join("\n") + (trailingNewline ? "\n" : "");
          const result = mentionedKeys(content);
          for (const key of keys) {
            expect(result.has(key)).toBe(false);
          }
          // Prose alone mentions nothing at all.
          expect([...result]).toEqual([]);
        },
      ),
    );
  });

  it("P8: never counts a line whose key is empty", () => {
    fc.assert(
      fc.property(
        fc.array(emptyKeyLineArb, { minLength: 1, maxLength: 6 }),
        keyArb,
        (emptyLines, key) => {
          const emptyOnly = emptyLines.map((l) => l.text).join("\n");
          expect(mentionedKeys(emptyOnly).has("")).toBe(false);
          expect([...mentionedKeys(emptyOnly)]).toEqual([]);

          // Empty-key lines also cannot perturb a real mention.
          const withReal = `${emptyOnly}\n${key}=value\n${emptyOnly}`;
          expect(sorted(mentionedKeys(withReal))).toEqual([key]);
        },
      ),
    );
  });

  it("P9: ignores the value entirely, so the same keys give the same set", () => {
    fc.assert(
      fc.property(
        distinctKeysArb(1, 5),
        fc.array(trickyValueArb, { minLength: 1, maxLength: 5 }),
        fc.array(trickyValueArb, { minLength: 1, maxLength: 5 }),
        (keys, valuesA, valuesB) => {
          const build = (values: string[]): string =>
            keys.map((key, i) => `${key}=${values[i % values.length]}`).join("\n");
          expect(sorted(mentionedKeys(build(valuesA)))).toEqual(
            sorted(mentionedKeys(build(valuesB))),
          );
          expect(sorted(mentionedKeys(build(valuesA)))).toEqual(sorted(keys));
        },
      ),
    );
  });

  it("P10: never surfaces any part of a value", () => {
    const SENTINEL = "z9secretsentinelz9";
    fc.assert(
      fc.property(
        distinctKeysArb(1, 5),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
        (keys, commented) => {
          const content = keys
            .map((key, i) => {
              const value = `${SENTINEL}${i}`;
              return commented[i % commented.length] ? `# ${key}=${value}` : `${key}=${value}`;
            })
            .join("\n");
          const result = mentionedKeys(content);
          for (const name of result) {
            expect(name.toLowerCase()).not.toContain(SENTINEL);
          }
          expect(sorted(result)).toEqual(sorted(keys));
        },
      ),
    );
  });

  it("P11: ignores whitespace padding around every line", () => {
    fc.assert(
      fc.property(
        fileArb(),
        fc.array(fc.tuple(wsArb, wsArb), { minLength: 1, maxLength: 12 }),
        ({ content }, pads) => {
          const padded = content
            .split("\n")
            .map((line, i) => {
              const [left, right] = at(pads, i % pads.length);
              return `${left}${line}${right}`;
            })
            .join("\n");
          expect(sorted(mentionedKeys(padded))).toEqual(sorted(mentionedKeys(content)));
        },
      ),
    );
  });

  it("P12: on realistic dotenv content, returns exactly the mentioned keys", () => {
    fc.assert(
      fc.property(fileArb(), ({ content, keys }) => {
        expect(sorted(mentionedKeys(content))).toEqual(sorted(keys));
      }),
    );
  });

  it("P13: appending lines never drops a key already mentioned", () => {
    fc.assert(
      fc.property(fileArb(), junkArb, ({ content }, extra) => {
        const before = mentionedKeys(content);
        const after = mentionedKeys(`${content}\n${extra}`);
        for (const key of before) {
          expect(after.has(key)).toBe(true);
        }
      }),
    );
  });

  it("P14: a live assignment and a commented placeholder mention the same key", () => {
    fc.assert(
      fc.property(distinctKeysArb(1, 6), valueArb, (keys, value) => {
        const live = keys.map((key) => `${key}=${value}`).join("\n");
        const commented = keys.map((key) => `# ${key}=`).join("\n");
        const exportedLive = keys.map((key) => `export ${key}=${value}`).join("\n");
        const exportedCommented = keys.map((key) => `#   export ${key}=`).join("\n");

        const expected = sorted(keys);
        expect(sorted(mentionedKeys(live))).toEqual(expected);
        expect(sorted(mentionedKeys(commented))).toEqual(expected);
        expect(sorted(mentionedKeys(exportedLive))).toEqual(expected);
        expect(sorted(mentionedKeys(exportedCommented))).toEqual(expected);
      }),
    );
  });

  it("P15: missingSecrets is exactly KNOWN_SECRETS minus mentionedKeys", () => {
    const knownKeys = KNOWN_SECRETS.map((spec) => spec.key);
    fc.assert(
      fc.property(
        fc.subarray(knownKeys),
        fc.array(fc.oneof(proseLineArb(knownKeys), blankLineArb), {
          maxLength: 5,
        }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }),
        (present, noise, commented) => {
          const lines = [
            ...noise.map((l) => l.text),
            ...present.map((key, i) =>
              commented[i % commented.length] ? `# ${key}=` : `${key}=x`,
            ),
          ];
          const content = lines.join("\n");
          const mentioned = mentionedKeys(content);

          for (const key of present) {
            expect(mentioned.has(key)).toBe(true);
          }
          expect(missingSecrets(content).map((spec) => spec.key)).toEqual(
            KNOWN_SECRETS.filter((spec) => !mentioned.has(spec.key)).map((spec) => spec.key),
          );
        },
      ),
    );
  });
});

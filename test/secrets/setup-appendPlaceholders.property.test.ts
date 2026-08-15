import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, appendPlaceholders, missingSecrets } from "../../src/secrets/setup.js";

/**
 * Property tests for `appendPlaceholders`, derived from the secrets-setup spec
 * only. The oracle is the spec text: append-only, one blank line of separation,
 * comment-only additions, empty spec list is the identity, and the
 * missingSecrets round trip settles after one run.
 */

type Spec = { key: string; description: string };

/** The spec talks about "existing stripped of trailing newlines". */
function stripTrailingNewlines(text: string): string {
  return text.replace(/\n+$/, "");
}

/**
 * What the spec guarantees is carried into the result. Content that is empty or
 * only whitespace "is treated as having no content: it is dropped rather than
 * preserved", so the prefix guarantee covers only content with a non-whitespace
 * character in it.
 */
function preservedPrefix(text: string): string {
  return text.trim().length === 0 ? "" : stripTrailingNewlines(text);
}

/**
 * A local dotenv-style parser following the documented rules: skip blank lines
 * and lines whose first non-space character is `#`, otherwise split on the
 * first `=`. Lines with no `=` define nothing. Returns [key, value] pairs in
 * file order so both presence and value can be compared.
 */
function parseLive(content: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    if (line.trimStart().startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    pairs.push([line.slice(0, eq).trim(), line.slice(eq + 1)]);
  }
  return pairs;
}

/** Greedy in-order containment of `needles` within `haystack`. */
function isSubsequence(needles: string[], haystack: string[]): boolean {
  let at = 0;
  for (const needle of needles) {
    const found = haystack.indexOf(needle, at);
    if (found === -1) return false;
    at = found + 1;
  }
  return true;
}

/** The command's real composition: top a file up with what it is missing. */
function topUp(content: string): string {
  return appendPlaceholders(content, missingSecrets(content));
}

const knownKeys: string[] = KNOWN_SECRETS.map((spec) => spec.key);

const keyArb = fc.constantFrom(
  ...knownKeys,
  "GH_TOKEN",
  "ANTHROPIC_API_KEY",
  "UNRELATED_KEY",
  "A",
  "SOME_OTHER_THING",
);

const valueArb = fc.constantFrom(
  "",
  "x",
  "ghp_pretend_token_value",
  "  padded value  ",
  "has=an=equals",
  "# not a comment",
  "sk-0123456789",
);

/** Lines shaped like the things a real secrets file carries. */
const lineArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("", "   ", "\t", "# just a note", "some prose without an equals"),
  fc.tuple(keyArb, valueArb).map(([key, value]) => `${key}=${value}`),
  fc.tuple(keyArb, valueArb).map(([key, value]) => `export ${key}=${value}`),
  fc.tuple(keyArb, valueArb).map(([key, value]) => `  ${key} = ${value}`),
  keyArb.map((key) => `# ${key}=`),
  keyArb.map((key) => `#${key}=`),
  keyArb.map((key) => `#   export ${key}=`),
  keyArb.map((key) => `# set ${key} before running`),
  fc.string({ maxLength: 20 }).map((raw) => raw.replace(/[\r\n]/g, " ")),
);

/** Empty, whitespace-only, prose, assignments, and varying trailing newlines. */
const existingArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom("", "   ", "\n", "\n\n\n", "  \n \t\n", "\t  ") },
  {
    weight: 7,
    arbitrary: fc
      .tuple(fc.array(lineArb, { maxLength: 8 }), fc.nat({ max: 4 }))
      .map(([lines, trailing]) => lines.join("\n") + "\n".repeat(trailing)),
  },
);

const descriptionArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(
    "GitHub token, from github.com/settings/tokens",
    "Anthropic API key",
    "value=with an equals sign",
    "# starts with a hash",
    "Short",
  ),
  fc
    .string({ minLength: 1, maxLength: 24 })
    .map((raw) => raw.replace(/[\r\n]/g, " "))
    .filter((raw) => raw.trim().length > 0),
);

const customSpecArb: fc.Arbitrary<Spec> = fc.record({
  key: fc.stringMatching(/^[A-Z][A-Z0-9_]{0,10}$/),
  description: descriptionArb,
});

/** Real subsets of KNOWN_SECRETS (order preserved) plus synthetic specs. */
const knownSubsetArb: fc.Arbitrary<Spec[]> = fc.subarray([...KNOWN_SECRETS] as Spec[]);

const specsArb: fc.Arbitrary<Spec[]> = fc.oneof(
  knownSubsetArb,
  fc.array(customSpecArb, { maxLength: 4 }),
);

describe("appendPlaceholders (property)", () => {
  it("always starts with the existing content stripped of trailing newlines", () => {
    fc.assert(
      fc.property(existingArb, specsArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        expect(result.startsWith(preservedPrefix(existing))).toBe(true);
      }),
    );
  });

  it("preserves every existing line, in order, in the result", () => {
    fc.assert(
      fc.property(existingArb, specsArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        const kept = preservedPrefix(existing);
        const existingLines = kept === "" ? [] : kept.split("\n");
        expect(isSubsequence(existingLines, result.split("\n"))).toBe(true);
      }),
    );
  });

  it("is the identity when there is nothing to append", () => {
    fc.assert(
      fc.property(existingArb, (existing) => {
        expect(appendPlaceholders(existing, [])).toBe(existing);
      }),
    );
  });

  it("never adds, removes, or changes a live variable", () => {
    fc.assert(
      fc.property(existingArb, specsArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        expect(parseLive(result)).toEqual(parseLive(existing));
      }),
    );
  });

  it("separates appended content by exactly one blank line, and never leads with one", () => {
    fc.assert(
      fc.property(
        existingArb,
        specsArb.filter((specs) => specs.length > 0),
        (existing, specs) => {
          const result = appendPlaceholders(existing, specs);
          const kept = preservedPrefix(existing);
          // Guarded by the append-only property asserted above.
          expect(result.startsWith(kept)).toBe(true);
          const appended = result.slice(kept.length);
          if (existing.trim() === "") {
            // Whitespace-only existing is dropped: no separator, no leading blank.
            expect(result.startsWith("\n")).toBe(false);
            expect(result).toBe(appended);
          } else {
            expect(appended.startsWith("\n\n")).toBe(true);
            expect(appended.startsWith("\n\n\n")).toBe(false);
          }
        },
      ),
    );
  });

  it("emits a commented placeholder line for every appended spec", () => {
    fc.assert(
      fc.property(existingArb, specsArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        for (const spec of specs) {
          expect(result).toMatch(new RegExp(`^#\\s*${spec.key}=`, "m"));
        }
      }),
    );
  });

  it("carries each spec's description into the appended block", () => {
    fc.assert(
      fc.property(existingArb, specsArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        for (const spec of specs) {
          expect(result.includes(spec.description.trim())).toBe(true);
        }
      }),
    );
  });

  it("leaves no appended known secret still reported as missing", () => {
    fc.assert(
      fc.property(existingArb, knownSubsetArb, (existing, specs) => {
        const result = appendPlaceholders(existing, specs);
        const stillMissing = missingSecrets(result).map((spec) => spec.key);
        for (const spec of specs) {
          expect(stillMissing).not.toContain(spec.key);
        }
      }),
    );
  });

  it("round trips: topping a file up leaves nothing missing", () => {
    fc.assert(
      fc.property(existingArb, (existing) => {
        expect(missingSecrets(topUp(existing))).toEqual([]);
      }),
    );
  });

  it("is idempotent in composition: running the command twice adds nothing", () => {
    fc.assert(
      fc.property(existingArb, (existing) => {
        const once = topUp(existing);
        expect(topUp(once)).toBe(once);
      }),
    );
  });
});

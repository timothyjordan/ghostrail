import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { renderFile } from "../../src/secrets/setup.js";

/**
 * Property tests for `renderFile`, derived from the secrets-setup spec alone.
 *
 * Spec claims under test (`## renderFile`):
 *  - Begins with a header comment.
 *  - Then one block per spec, in the given order: the description as a comment,
 *    followed by a commented placeholder line `# KEY=`.
 *  - Every non-blank line is either a comment or a commented placeholder, so a
 *    freshly rendered file parses to zero live variables.
 *  - Ends with exactly one trailing newline.
 *  - `renderFile([])` still returns the header, and still ends with one newline.
 */

interface SecretSpec {
  key: string;
  description: string;
}

// --------------------------------------------------------------------------
// A local dotenv-style parser. This is the oracle for "zero live variables":
// it is written from the spec's own description of what a live assignment is
// (skip blanks and `#` lines, split the rest on the first `=`), and knows
// nothing about the implementation.
// --------------------------------------------------------------------------
function parseLiveVars(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    let key = line.slice(0, eq).trim();
    // The loader treats `export FOO=bar` as an assignment too.
    if (/^export\s+/.test(key)) key = key.replace(/^export\s+/, "").trim();
    if (key === "") continue;
    vars[key] = line.slice(eq + 1);
  }
  return vars;
}

function lines(content: string): string[] {
  return content.split("\n");
}

function nonBlankLines(content: string): string[] {
  return lines(content).filter((line) => line.trim() !== "");
}

/** Matches a commented placeholder line for `key`, e.g. `# KEY=`. */
function placeholderPattern(key: string): RegExp {
  return new RegExp(`^#\\s*(?:export\\s+)?${key}\\s*=\\s*$`);
}

function firstPlaceholderIndex(content: string, key: string): number {
  const pattern = placeholderPattern(key);
  return lines(content).findIndex((line) => pattern.test(line.trim()));
}

// --------------------------------------------------------------------------
// Generators
// --------------------------------------------------------------------------
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const KEY_TAIL = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split("");

/** Keys that satisfy the spec's `/^[A-Z][A-Z0-9_]*$/` shape. */
const keyArb: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom(...UPPER), fc.array(fc.constantFrom(...KEY_TAIL), { maxLength: 15 }))
  .map(([head, tail]) => head + tail.join(""));

const PLAIN_DESC_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;()/ ".split("");

/** Non-empty, single-line descriptions with no `#` or `=` in them. */
const plainDescriptionArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...PLAIN_DESC_CHARS), { minLength: 1, maxLength: 60 })
  .map((chars) => chars.join("").trim())
  .filter((text) => text.length > 0);

const NASTY_FRAGMENTS = [
  "SECRET=live-value",
  "# GH_TOKEN=ghp_example",
  "export EVIL=1",
  "a\"b'c",
  "key=value # trailing",
  "===",
  "#",
  '"quoted=value"',
  "$(whoami)",
  "back\\slash",
  "  =leading-equals",
  "#!/bin/sh",
];

/**
 * Descriptions that carry the characters a naive renderer could turn into a
 * live assignment (`=`, `#`, quotes). Still single-line and non-empty, which
 * is all the spec promises about a description.
 */
const adversarialDescriptionArb: fc.Arbitrary<string> = fc
  .tuple(
    plainDescriptionArb,
    fc.constantFrom(...NASTY_FRAGMENTS),
    fc.constantFrom(...NASTY_FRAGMENTS),
    plainDescriptionArb,
  )
  .map((parts) => parts.join(" ").trim())
  .filter((text) => text.length > 0 && !text.includes("\n"));

function specListArb(descriptionArb: fc.Arbitrary<string>): fc.Arbitrary<SecretSpec[]> {
  return fc.uniqueArray(fc.record({ key: keyArb, description: descriptionArb }), {
    maxLength: 8,
    selector: (spec) => spec.key,
  });
}

const plainSpecs = specListArb(plainDescriptionArb);
const adversarialSpecs = specListArb(adversarialDescriptionArb);

describe("renderFile (property)", () => {
  it("ends with exactly one trailing newline, for any spec list", () => {
    fc.assert(
      fc.property(plainSpecs, (specs) => {
        const out = renderFile(specs);
        expect(typeof out).toBe("string");
        expect(out.length).toBeGreaterThan(0);
        expect(out.endsWith("\n")).toBe(true);
        expect(out.endsWith("\n\n")).toBe(false);
      }),
    );
  });

  it("emits only comment lines: every non-blank line starts with # after trimming", () => {
    fc.assert(
      fc.property(adversarialSpecs, (specs) => {
        const out = renderFile(specs);
        const offenders = nonBlankLines(out).filter((line) => !line.trim().startsWith("#"));
        expect(offenders).toEqual([]);
      }),
    );
  });

  it("parses to zero live variables, for any spec list", () => {
    fc.assert(
      fc.property(plainSpecs, (specs) => {
        expect(parseLiveVars(renderFile(specs))).toEqual({});
      }),
    );
  });

  it("parses to zero live variables even when descriptions contain =, # and quotes", () => {
    fc.assert(
      fc.property(adversarialSpecs, (specs) => {
        expect(parseLiveVars(renderFile(specs))).toEqual({});
      }),
    );
  });

  it("renders a commented placeholder line for every provided key", () => {
    fc.assert(
      fc.property(plainSpecs, (specs) => {
        const out = renderFile(specs);
        for (const spec of specs) {
          const matches = lines(out).filter((line) =>
            placeholderPattern(spec.key).test(line.trim()),
          );
          expect(
            matches.length,
            `expected a commented placeholder line for ${spec.key}`,
          ).toBeGreaterThanOrEqual(1);
        }
      }),
    );
  });

  it("keeps placeholders in the order the specs were given", () => {
    fc.assert(
      fc.property(plainSpecs, (specs) => {
        const out = renderFile(specs);
        const positions = specs.map((spec) => firstPlaceholderIndex(out, spec.key));
        for (const position of positions) {
          expect(position).toBeGreaterThanOrEqual(0);
        }
        const sorted = [...positions].sort((a, b) => a - b);
        expect(positions).toEqual(sorted);
      }),
    );
  });

  it("always contains the header, regardless of list length", () => {
    const headerLines = nonBlankLines(renderFile([]));
    // `renderFile([])` still returns the header, so it must be non-empty and
    // made only of comments.
    expect(headerLines.length).toBeGreaterThan(0);
    for (const line of headerLines) {
      expect(line.trim().startsWith("#")).toBe(true);
    }

    fc.assert(
      fc.property(plainSpecs, (specs) => {
        const out = renderFile(specs);
        // The header comes first, then one block per spec, so the header lines
        // are a prefix of the rendered non-blank lines.
        const rendered = nonBlankLines(out);
        expect(rendered.slice(0, headerLines.length)).toEqual(headerLines);
        // And nothing from a spec block can precede the header.
        const firstPlaceholder = specs.length
          ? Math.min(...specs.map((spec) => firstPlaceholderIndex(out, spec.key)))
          : Number.POSITIVE_INFINITY;
        expect(firstPlaceholder).toBeGreaterThan(0);
      }),
    );
  });

  it("includes each spec's description in the output", () => {
    fc.assert(
      fc.property(plainSpecs, (specs) => {
        const out = renderFile(specs);
        for (const spec of specs) {
          expect(
            out.includes(spec.description),
            `expected description of ${spec.key} to appear in the output`,
          ).toBe(true);
        }
      }),
    );
  });

  it("is pure: same input renders identically and the input is not mutated", () => {
    fc.assert(
      fc.property(adversarialSpecs, (specs) => {
        const snapshot = specs.map((spec) => ({ ...spec }));
        const first = renderFile(specs);
        const second = renderFile(specs);
        expect(second).toBe(first);
        expect(specs).toEqual(snapshot);
      }),
    );
  });
});

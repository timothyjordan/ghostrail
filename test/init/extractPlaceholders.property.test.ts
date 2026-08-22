import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { extractPlaceholders } from "../../src/init/drift.js";

/**
 * Oracle: the spec for `ghostrail init --update` (TJ-1534).
 *
 * "Every distinct `{{name}}` in the text, where `name` is one or more ASCII
 * letters, digits, or underscores with no surrounding spaces. Returned sorted
 * and deduplicated, so the result is a set with a stable order... Never throws.
 * Deterministic. An empty text yields an empty array."
 */

const NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split("");

/** A name the spec says the renderer knows: one or more ASCII letters, digits, or underscores. */
const nameArb = fc.string({
  unit: fc.constantFrom(...NAME_CHARS),
  minLength: 1,
  maxLength: 12,
});

/** Text stuffed with the tokens that make placeholder scanning hard. */
const braceSoupArb = fc
  .array(
    fc.oneof(
      fc.constantFrom("{{", "}}", "{", "}", "{{}}", " ", "\n", "\t", "-", ".", ":", "id", "ID"),
      nameArb,
    ),
    { maxLength: 40 },
  )
  .map((parts) => parts.join(""));

/** Any text at all, including lone surrogates and non-printable code units. */
const anyTextArb = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  braceSoupArb,
  fc.constant(""),
);

/** Text that cannot contain a placeholder, because it has no braces to build one from. */
const braceFreeArb = fc.string().filter((s) => !s.includes("{") && !s.includes("}"));

describe("extractPlaceholders: properties", () => {
  it("never throws, and always returns an array of strings", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        const result = extractPlaceholders(text);
        expect(Array.isArray(result)).toBe(true);
        for (const name of result) {
          expect(typeof name).toBe("string");
        }
      }),
    );
  });

  it("always returns a sorted, duplicate-free list", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        const result = extractPlaceholders(text);
        expect(result).toEqual([...result].sort());
        expect(new Set(result).size).toBe(result.length);
      }),
    );
  });

  it("only ever returns non-empty names of ASCII letters, digits, and underscores", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        for (const name of extractPlaceholders(text)) {
          expect(name.length).toBeGreaterThan(0);
          expect(name).toMatch(/^[A-Za-z0-9_]+$/);
        }
      }),
    );
  });

  it("is deterministic: two calls on the same text agree", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        expect(extractPlaceholders(text)).toEqual(extractPlaceholders(text));
      }),
    );
  });

  it("round-trips: a name embedded as {{name}} comes back", () => {
    fc.assert(
      fc.property(fc.string(), nameArb, fc.string(), (before, name, after) => {
        expect(extractPlaceholders(`${before}{{${name}}}${after}`)).toContain(name);
      }),
    );
  });

  it("never reports the spaced form {{ name }}, which the renderer does not substitute", () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        expect(extractPlaceholders(`prefix {{ ${name} }} suffix`)).toEqual([]);
      }),
    );
  });

  it("never reports a name carrying a character outside the allowed set", () => {
    fc.assert(
      fc.property(nameArb, fc.constantFrom("-", ".", ":", "/", " ", "\n"), nameArb, (a, sep, b) => {
        expect(extractPlaceholders(`text {{${a}${sep}${b}}} text`)).toEqual([]);
      }),
    );
  });

  it("is a set, not a sequence: the order names appear in does not change the answer", () => {
    fc.assert(
      fc.property(fc.array(nameArb, { maxLength: 8 }), (names) => {
        const forward = names.map((n) => `{{${n}}}`).join(" x ");
        const backward = [...names]
          .reverse()
          .map((n) => `{{${n}}}`)
          .join(" y ");
        expect(extractPlaceholders(forward)).toEqual(extractPlaceholders(backward));
      }),
    );
  });

  it("is idempotent under repetition: doubling the text yields the same names", () => {
    fc.assert(
      fc.property(braceSoupArb, (text) => {
        expect(extractPlaceholders(`${text}\n${text}`)).toEqual(extractPlaceholders(text));
      }),
    );
  });

  it("is unaffected by surrounding text that contains no braces", () => {
    fc.assert(
      fc.property(braceSoupArb, braceFreeArb, braceFreeArb, (text, before, after) => {
        expect(extractPlaceholders(`${before}${text}${after}`)).toEqual(extractPlaceholders(text));
      }),
    );
  });
});

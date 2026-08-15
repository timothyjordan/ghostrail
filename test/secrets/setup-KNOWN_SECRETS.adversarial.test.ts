import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS } from "../../src/secrets/setup.js";

// The one real source import in this file. The spec makes drift between these
// two modules the defect under test, so the oracle for the key list has to be
// the other module itself, not a literal list copied into the test.
import { DEFAULT_FORWARD_ENV } from "../../src/factory/build.js";

/**
 * Oracle: the `KNOWN_SECRETS` section of the secrets-setup spec (TJ-1504).
 *
 * Stated contract:
 *  - one entry per name in `DEFAULT_FORWARD_ENV`, in that same order, no others;
 *    a name added there without a description here is a defect the suite must
 *    fail on rather than silently omit
 *  - every `description` is non-empty and single-line (contains no `\n`)
 *  - every `key` matches /^[A-Z][A-Z0-9_]*$/
 *
 * Implied by "one entry per name" plus the ordered deep-equal: no duplicate keys.
 */

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;

const keys = (): string[] => KNOWN_SECRETS.map((spec) => spec.key);

describe("KNOWN_SECRETS", () => {
  describe("shape", () => {
    it("is a non-empty array-like collection of specs", () => {
      expect(Array.isArray(KNOWN_SECRETS)).toBe(true);
      expect(KNOWN_SECRETS.length).toBeGreaterThan(0);
    });

    it("exposes exactly a string key and a string description on every entry", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(typeof spec).toBe("object");
        expect(spec).not.toBeNull();
        expect(typeof spec.key).toBe("string");
        expect(typeof spec.description).toBe("string");
      }
    });
  });

  describe("key", () => {
    it("matches /^[A-Z][A-Z0-9_]*$/ for every entry", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(
          KEY_PATTERN.test(spec.key),
          `key ${JSON.stringify(spec.key)} is not a plausible env var name`,
        ).toBe(true);
      }
    });

    it("carries no leading or trailing whitespace (a stricter read of the same pattern)", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(spec.key).toBe(spec.key.trim());
      }
    });

    it("never repeats a key", () => {
      const seen = keys();
      const duplicates = seen.filter((key, index) => seen.indexOf(key) !== index);
      expect(duplicates, `duplicate keys: ${duplicates.join(", ")}`).toEqual([]);
      expect(new Set(seen).size).toBe(seen.length);
    });
  });

  describe("description", () => {
    it("is non-empty for every entry", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(spec.description.length, `empty description for ${spec.key}`).toBeGreaterThan(0);
      }
    });

    it("is not merely whitespace for any entry", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(spec.description.trim(), `blank description for ${spec.key}`).not.toBe("");
      }
    });

    it("is single-line: contains no newline of any flavour", () => {
      for (const spec of KNOWN_SECRETS) {
        expect(
          spec.description.includes("\n"),
          `description for ${spec.key} contains a line feed`,
        ).toBe(false);
        // A lone CR would still break the one-comment-line rendering the spec
        // describes, so it fails the same "one line" requirement.
        expect(
          spec.description.includes("\r"),
          `description for ${spec.key} contains a carriage return`,
        ).toBe(false);
      }
    });
  });

  describe("drift against DEFAULT_FORWARD_ENV", () => {
    it("has keys that deep-equal DEFAULT_FORWARD_ENV, in the same order", () => {
      expect(keys()).toEqual([...DEFAULT_FORWARD_ENV]);
    });

    it("describes every forwarded name (a new forwarded name without a description fails here)", () => {
      const described = new Set(keys());
      const undescribed = [...DEFAULT_FORWARD_ENV].filter((name) => !described.has(name));
      expect(
        undescribed,
        `forwarded names with no KNOWN_SECRETS description: ${undescribed.join(", ")}`,
      ).toEqual([]);
    });

    it("describes nothing ghostrail does not forward", () => {
      const forwarded = new Set<string>([...DEFAULT_FORWARD_ENV]);
      const extra = keys().filter((key) => !forwarded.has(key));
      expect(extra, `described names that are not forwarded: ${extra.join(", ")}`).toEqual([]);
    });

    it("has exactly one entry per forwarded name", () => {
      expect(KNOWN_SECRETS.length).toBe([...DEFAULT_FORWARD_ENV].length);
    });
  });
});

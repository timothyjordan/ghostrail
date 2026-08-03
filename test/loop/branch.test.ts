import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { branchName, slugify } from "../../src/loop/branch.js";

const FC_OPTS = { seed: 424242, numRuns: 1000 } as const;

describe("slugify", () => {
  it("lowercases and hyphenates a normal title", () => {
    expect(slugify("Fix the Header Bug!")).toBe("fix-the-header-bug");
  });

  it("collapses runs of whitespace into a single hyphen and trims", () => {
    expect(slugify("  Multiple   spaces ")).toBe("multiple-spaces");
  });

  it("treats underscore as non-alphanumeric", () => {
    expect(slugify("Hello_World")).toBe("hello-world");
  });

  it("returns empty string for all-punctuation title", () => {
    expect(slugify("!!!")).toBe("");
  });

  it("returns empty string for empty title", () => {
    expect(slugify("")).toBe("");
  });

  it("treats non-ascii letters as non-[a-z0-9]", () => {
    expect(slugify("café déjà")).toBe("caf-d-j");
  });

  it("keeps numbers", () => {
    expect(slugify("v2 Point 3")).toBe("v2-point-3");
  });

  it("truncates to maxLength", () => {
    expect(slugify("abcdefghij", 5)).toBe("abcde");
  });

  it("drops a trailing hyphen left by truncation", () => {
    expect(slugify("ab cd ef", 3)).toBe("ab");
  });

  it("defaults maxLength to 40", () => {
    const title = "a".repeat(50);
    expect(slugify(title)).toBe("a".repeat(40));
  });

  it("property: output only contains [a-z0-9-]", () => {
    fc.assert(
      fc.property(fc.string(), (title) => {
        const out = slugify(title);
        expect(out).toMatch(/^[a-z0-9-]*$/);
      }),
      FC_OPTS,
    );
  });

  it("property: output never starts or ends with '-' and never contains '--'", () => {
    fc.assert(
      fc.property(fc.string(), (title) => {
        const out = slugify(title);
        if (out.length > 0) {
          expect(out.startsWith("-")).toBe(false);
          expect(out.endsWith("-")).toBe(false);
        }
        expect(out.includes("--")).toBe(false);
      }),
      FC_OPTS,
    );
  });

  it("property: output length never exceeds maxLength", () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 1, max: 100 }), (title, maxLength) => {
        const out = slugify(title, maxLength);
        expect(out.length).toBeLessThanOrEqual(maxLength);
      }),
      FC_OPTS,
    );
  });
});

describe("branchName", () => {
  it("joins prefix, lowercased id, and slug", () => {
    expect(branchName("fix", "TJ-123", "Fix the bug")).toBe("fix/tj-123-fix-the-bug");
  });

  it("omits the slug (and its hyphen) when the slug is empty", () => {
    expect(branchName("fix", "TJ-9", "!!!")).toBe("fix/tj-9");
  });

  it("lowercases the id", () => {
    expect(branchName("feat", "ABC-1", "Hello World")).toBe("feat/abc-1-hello-world");
  });

  it("property: always starts with `${prefix}/` and contains no whitespace", () => {
    fc.assert(
      fc.property(
        // prefix and id are identifier tokens (no whitespace), matching the
        // spec's examples ("fix", "TJ-123"); title stays fully adversarial
        // since slugify is what strips it.
        fc.stringMatching(/^[a-z]{1,10}$/),
        fc.stringMatching(/^[A-Za-z0-9-]{1,15}$/),
        fc.string(),
        (prefix, id, title) => {
          const out = branchName(prefix, id, title);
          expect(out.startsWith(`${prefix}/`)).toBe(true);
          expect(out).not.toMatch(/\s/);
        },
      ),
      FC_OPTS,
    );
  });
});

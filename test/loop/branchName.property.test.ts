import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { branchName, slugify } from "../../src/loop/branch.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const LOWER_ALNUM = [...LOWER, ...DIGITS];
const MIXED_ALNUM = [...LOWER, ...UPPER, ...DIGITS];

/**
 * A token over `alphabet` that never starts or ends with a hyphen, so the token
 * itself is already slug-shaped and carries no trailing-hyphen ambiguity.
 */
function token(alphabet: string[], maxExtra = 8): fc.Arbitrary<string> {
  return fc
    .tuple(
      fc.constantFrom(...alphabet),
      fc.array(fc.constantFrom(...alphabet, "-"), { maxLength: maxExtra }),
      fc.constantFrom(...alphabet),
    )
    .map(([first, middle, last]) => first + middle.join("") + last);
}

/** Branch prefixes, e.g. "ghostrail", "feat-x". No slashes, so `<prefix>/` is unambiguous. */
const prefixArb = token(LOWER_ALNUM);

/** Work item ids in any case, e.g. "TJ-1689", "tj-1689". */
const idArb = token(MIXED_ALNUM);

/** Cycle tags, e.g. "2026-08", "w34". Non-empty and never hyphen-terminated. */
const cycleArb = token(LOWER_ALNUM, 6);

/** Any title at all, including empty and all-punctuation ones. */
const titleArb = fc.string();

/** Titles that slug to nothing: empty, whitespace or pure punctuation. */
const emptySlugTitleArb = fc
  .array(fc.constantFrom(" ", ".", ",", "!", "?", "-", "_", "/", "#", "*", "\t", "(", ")"), {
    maxLength: 12,
  })
  .map((chars) => chars.join(""));

describe("branchName (property)", () => {
  it("returns `<prefix>/<id>-<slug(title)>` with the id lowercased", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, (prefix, id, title) => {
        const slug = slugify(title);
        const expected = slug
          ? `${prefix}/${id.toLowerCase()}-${slug}`
          : `${prefix}/${id.toLowerCase()}`;
        expect(branchName(prefix, id, title)).toBe(expected);
      }),
      RUNS,
    );
  });

  it("lowercases the id whatever case it arrives in", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        titleArb,
        fc.option(cycleArb, { nil: undefined }),
        (prefix, id, title, cycle) => {
          expect(branchName(prefix, id, title, cycle)).toBe(
            branchName(prefix, id.toLowerCase(), title, cycle),
          );
          expect(branchName(prefix, id.toUpperCase(), title, cycle)).toBe(
            branchName(prefix, id.toLowerCase(), title, cycle),
          );
        },
      ),
      RUNS,
    );
  });

  it("starts with `<prefix>/<lowercased id>`, keeping both intact", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        titleArb,
        fc.option(cycleArb, { nil: undefined }),
        (prefix, id, title, cycle) => {
          expect(
            branchName(prefix, id, title, cycle).startsWith(`${prefix}/${id.toLowerCase()}`),
          ).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("returns `<prefix>/<id>` with no trailing hyphen when the title slugs to nothing", () => {
    fc.assert(
      fc.property(prefixArb, idArb, emptySlugTitleArb, (prefix, id, title) => {
        const result = branchName(prefix, id, title);
        expect(result).toBe(`${prefix}/${id.toLowerCase()}`);
        expect(result.endsWith("-")).toBe(false);
      }),
      RUNS,
    );
  });

  it("never ends the branch name with a hyphen", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        fc.oneof(titleArb, emptySlugTitleArb),
        fc.oneof(fc.constant(undefined), fc.constant(""), cycleArb),
        (prefix, id, title, cycle) => {
          expect(branchName(prefix, id, title, cycle).endsWith("-")).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("appends the cycle to the end, separated by a hyphen", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, cycleArb, (prefix, id, title, cycle) => {
        expect(branchName(prefix, id, title, cycle)).toBe(
          `${branchName(prefix, id, title)}-${cycle}`,
        );
      }),
      RUNS,
    );
  });

  it("does not drop or alter the prefix, id or title slug when a cycle is supplied", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, cycleArb, (prefix, id, title, cycle) => {
        const without = branchName(prefix, id, title);
        const withCycle = branchName(prefix, id, title, cycle);
        expect(withCycle.startsWith(`${without}-`)).toBe(true);
        expect(withCycle.endsWith(cycle)).toBe(true);
        expect(withCycle.length).toBeGreaterThan(without.length);
      }),
      RUNS,
    );
  });

  it("treats omitting the cycle and passing undefined as the same call", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, (prefix, id, title) => {
        expect(branchName(prefix, id, title, undefined)).toBe(branchName(prefix, id, title));
      }),
      RUNS,
    );
  });

  it("treats an empty-string cycle as no cycle at all", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, (prefix, id, title) => {
        expect(branchName(prefix, id, title, "")).toBe(branchName(prefix, id, title));
      }),
      RUNS,
    );
  });

  it("gives two different cycle tags two different branch names", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        titleArb,
        cycleArb,
        cycleArb,
        (prefix, id, title, cycleA, cycleB) => {
          fc.pre(cycleA !== cycleB);
          expect(branchName(prefix, id, title, cycleA)).not.toBe(
            branchName(prefix, id, title, cycleB),
          );
        },
      ),
      RUNS,
    );
  });

  it("gives a cycled branch a different name from the uncycled one", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, cycleArb, (prefix, id, title, cycle) => {
        expect(branchName(prefix, id, title, cycle)).not.toBe(branchName(prefix, id, title));
      }),
      RUNS,
    );
  });

  it("gives every attempt at one cycle the same branch name", () => {
    fc.assert(
      fc.property(prefixArb, idArb, titleArb, cycleArb, (prefix, id, title, cycle) => {
        const first = branchName(prefix, id, title, cycle);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          expect(branchName(prefix, id, title, cycle)).toBe(first);
        }
      }),
      RUNS,
    );
  });

  it("is deterministic: the same arguments always give the same result", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        fc.oneof(titleArb, emptySlugTitleArb),
        fc.oneof(fc.constant(undefined), fc.constant(""), cycleArb),
        (prefix, id, title, cycle) => {
          expect(branchName(prefix, id, title, cycle)).toBe(branchName(prefix, id, title, cycle));
        },
      ),
      RUNS,
    );
  });

  it("separates the prefix from the rest with exactly one slash", () => {
    fc.assert(
      fc.property(
        prefixArb,
        idArb,
        fc.oneof(titleArb, emptySlugTitleArb),
        fc.oneof(fc.constant(undefined), fc.constant(""), cycleArb),
        (prefix, id, title, cycle) => {
          const result = branchName(prefix, id, title, cycle);
          expect(result.indexOf("/")).toBe(prefix.length);
          expect(result.split("/").length).toBe(2);
        },
      ),
      RUNS,
    );
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../src/loop/index.js";
import { GHOSTRAIL_MARKER, prBody } from "../../src/publish/index.js";

/**
 * Oracle: the TJ-1537 spec for `prBody` only. Nothing here was derived from the
 * implementation.
 *
 * The spec pins the parts and their order but not the blank-line padding
 * between them, so these properties assert presence, ordering by position, and
 * substring survival rather than any exact body.
 */

const WHAT_CHANGED = "## What changed";
const HOW_TO_TEST = "## How to test";

/** Text that cannot collide with ghostrail's own structural strings. */
const plainText = fc
  .string({ maxLength: 120 })
  .filter(
    (s) =>
      !s.includes("What changed") &&
      !s.includes("How to test") &&
      !s.includes(GHOSTRAIL_MARKER) &&
      !s.includes("---"),
  );

/** Anything at all, including prose that imitates ghostrail's own structure. */
const anyText = fc.oneof(
  fc.string({ maxLength: 200 }),
  fc.string({ maxLength: 200, unit: "grapheme" }),
  fc.constantFrom(
    WHAT_CHANGED,
    HOW_TO_TEST,
    GHOSTRAIL_MARKER,
    "---",
    `A body ends with ${GHOSTRAIL_MARKER} always.`,
    `${HOW_TO_TEST}\n\nrun it`,
    "```ts\n\nconst a = 1;\n\n```",
    "- one\n  - two\n    - three",
  ),
);

/** Whitespace-only strings, which the spec treats as "no test plan". */
const blankText = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\f", ""), { maxLength: 8 })
  .map((chars) => chars.join(""));

const nonBlankText = anyText.filter((s) => s.trim().length > 0);

/** Tracker-shaped ids that cannot collide with the structural strings. */
const safeId = fc
  .string({
    minLength: 1,
    maxLength: 12,
    unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-".split("")),
  })
  .filter((s) => !s.includes("---"));

function makeItem(
  id: string,
  title: string,
  url: string | undefined,
  description: string | undefined,
): WorkItem {
  const workItem: WorkItem = { id, title };
  if (url !== undefined) workItem.url = url;
  if (description !== undefined) workItem.description = description;
  return workItem;
}

const itemArb = fc
  .record({
    id: anyText,
    title: anyText,
    url: fc.option(anyText, { nil: undefined }),
    description: fc.option(anyText, { nil: undefined }),
  })
  .map(({ id, title, url, description }) => makeItem(id, title, url, description));

const safeItemArb = fc
  .record({
    id: safeId,
    title: plainText,
    url: fc.option(plainText, { nil: undefined }),
    description: fc.option(plainText, { nil: undefined }),
  })
  .map(({ id, title, url, description }) => makeItem(id, title, url, description));

const optionalPlan = fc.option(anyText, { nil: undefined });

describe("prBody properties", () => {
  it("never throws and always returns a string", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        expect(typeof prBody(workItem, summary, testPlan)).toBe("string");
      }),
      { numRuns: 300 },
    );
  });

  it("always ends with the marker, with nothing but whitespace after it", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const body = prBody(workItem, summary, testPlan);
        expect(body.trimEnd().endsWith(GHOSTRAIL_MARKER)).toBe(true);
        const after = body.slice(body.lastIndexOf(GHOSTRAIL_MARKER) + GHOSTRAIL_MARKER.length);
        expect(after.trim()).toBe("");
      }),
      { numRuns: 300 },
    );
  });

  it("always carries the what-changed heading on a line of its own", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const body = prBody(workItem, summary, testPlan);
        expect(body.split("\n")).toContain(WHAT_CHANGED);
      }),
      { numRuns: 300 },
    );
  });

  it("always names the item id in the factory-run line", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const body = prBody(workItem, summary, testPlan);
        expect(body).toContain(`Factory run for ${workItem.id}.`);
      }),
      { numRuns: 300 },
    );
  });

  it("always renders a non-blank test plan under its heading", () => {
    fc.assert(
      fc.property(itemArb, anyText, nonBlankText, (workItem, summary, testPlan) => {
        const body = prBody(workItem, summary, testPlan);
        expect(body.split("\n")).toContain(HOW_TO_TEST);
        expect(body).toContain(testPlan.trim());
      }),
      { numRuns: 300 },
    );
  });

  it("never renders the how-to-test heading for a blank or absent plan", () => {
    fc.assert(
      fc.property(
        safeItemArb,
        plainText,
        fc.option(blankText, { nil: undefined }),
        (workItem, summary, testPlan) => {
          const body = prBody(workItem, summary, testPlan);
          expect(body).not.toContain("How to test");
        },
      ),
      { numRuns: 300 },
    );
  });

  it("always contains the trimmed summary verbatim", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const body = prBody(workItem, summary, testPlan);
        expect(body).toContain(summary.trim());
      }),
      { numRuns: 300 },
    );
  });

  it("is deterministic: same inputs, same output", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const first = prBody(workItem, summary, testPlan);
        const second = prBody(workItem, summary, testPlan);
        const third = prBody(structuredClone(workItem), summary, testPlan);
        expect(second).toBe(first);
        expect(third).toBe(first);
      }),
      { numRuns: 300 },
    );
  });

  it("never mutates the item argument", () => {
    fc.assert(
      fc.property(itemArb, anyText, optionalPlan, (workItem, summary, testPlan) => {
        const before = structuredClone(workItem);
        prBody(workItem, summary, testPlan);
        expect(workItem).toEqual(before);
        expect(Object.keys(workItem)).toEqual(Object.keys(before));
      }),
      { numRuns: 300 },
    );
  });

  it("keeps the marker last and the footer after the heading even when the prose imitates them", () => {
    fc.assert(
      fc.property(safeId, anyText, optionalPlan, (id, summary, testPlan) => {
        const body = prBody({ id, title: "A title" }, summary, testPlan);
        const footerAt = body.lastIndexOf(`Factory run for ${id}.`);
        const markerAt = body.lastIndexOf(GHOSTRAIL_MARKER);

        expect(footerAt).toBeGreaterThanOrEqual(0);
        expect(body.indexOf(WHAT_CHANGED)).toBeLessThan(footerAt);
        expect(markerAt).toBeGreaterThan(footerAt);
        expect(body.trimEnd().endsWith(GHOSTRAIL_MARKER)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("emits a valid GitHub closing line in the footer for GH-<N> items with same-repo or cross-repo urls", () => {
    const slugSegment = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,12}$/);
    const positiveInt = fc.integer({ min: 1, max: 999_999 });

    fc.assert(
      fc.property(
        positiveInt,
        slugSegment,
        slugSegment,
        slugSegment,
        slugSegment,
        plainText,
        optionalPlan,
        (num, issueOwner, issueRepo, prOwner, prRepo, summary, testPlan) => {
          const id = `GH-${num}`;
          const issueSlug = `${issueOwner}/${issueRepo}`;
          const prSlug = `${prOwner}/${prRepo}`;
          const url = `https://github.com/${issueSlug}/issues/${num}`;

          const sameRepoBody = prBody({ id, title: "Issue", url }, summary, testPlan, {
            repoSlug: issueSlug,
          });
          expect(sameRepoBody).toContain(
            `Factory run for ${id}.\n${url}\nCloses #${num}\n\n${GHOSTRAIL_MARKER}`,
          );
          expect(sameRepoBody.endsWith(GHOSTRAIL_MARKER)).toBe(true);

          const otherRepoBody = prBody({ id, title: "Issue", url }, summary, testPlan, {
            repoSlug: prSlug,
          });
          const expectedClosing =
            prSlug.toLowerCase() === issueSlug.toLowerCase()
              ? `Closes #${num}`
              : `Closes ${issueSlug}#${num}`;
          expect(otherRepoBody).toContain(
            `Factory run for ${id}.\n${url}\n${expectedClosing}\n\n${GHOSTRAIL_MARKER}`,
          );
          expect(otherRepoBody.endsWith(GHOSTRAIL_MARKER)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("never emits a GitHub closing line in the footer for non-GH ids", () => {
    const nonGhId = safeId.filter((id) => !/^GH-[1-9]\d*$/.test(id));
    fc.assert(
      fc.property(nonGhId, plainText, optionalPlan, (id, summary, testPlan) => {
        const body = prBody({ id, title: "Non-GH" }, summary, testPlan, {
          repoSlug: "acme/app",
        });
        const footerStart = body.lastIndexOf(`Factory run for ${id}.`);
        expect(footerStart).toBeGreaterThanOrEqual(0);
        expect(body.slice(footerStart)).not.toContain("Closes ");
      }),
      { numRuns: 200 },
    );
  });
});

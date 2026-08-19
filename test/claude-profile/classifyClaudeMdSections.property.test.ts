import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyClaudeMdSections } from "../../src/claude-profile/classify.js";

/**
 * Property tests for `classifyClaudeMdSections`, derived only from the TJ-1530
 * spec and the declared public surface. The implementation was not read while
 * writing these, and the concrete signal list was never inspected: the phrase
 * pools below come from the spec's own prose about the three families.
 *
 * Spec invariants under test:
 *  - never throws, for any array of sections
 *  - one result per input section, same order, `heading`/`body` unchanged
 *  - every verdict is exactly "keep" or "drop"
 *  - drop => non-empty string reason; keep => no `reason` property at all
 *  - deterministic and pure: same input, same output; input never mutated
 *  - each section is judged independently of the others
 */

/** Local structural mirror of the exported `Section` shape. */
type Section = { heading: string; body: string };

/** Phrasings the spec names for the interactive-only family. */
const INTERACTIVE_PHRASES = [
  "Show the model in the statusline.",
  "Rebind the submit keybinding.",
  "Use the keyboard shortcut to accept.",
  "Run the /deploy slash command.",
  "Set the theme to dark.",
  "Install the VS Code extension.",
  "The editor integration shows diffs inline.",
];

/** Phrasings the spec names for the waits-on-a-human family. */
const HUMAN_PHRASES = [
  "Ask the user before starting.",
  "Prompt the user to test locally.",
  "Get explicit permission first.",
  "Require user confirmation.",
  "Wait for the user to reply.",
  "This needs approval from a person.",
  "Confirm with a human before continuing.",
];

/** Phrasings the spec names for the git family. */
const GIT_PHRASES = [
  "Create a branch with a meaningful name.",
  "Open a pull request when ready.",
  "Push to remote after all tasks are done.",
  "Merge to main once tests pass.",
  "Make a local commit per todo item.",
];

/** Prose that names none of the three concerns. */
const INNOCENT_PHRASES = [
  "Prefer camelCase for locals and PascalCase for exported types.",
  "Keep functions small.",
  "Test files sit next to the file they cover.",
  "Document every exported symbol.",
  "",
  "   ",
  "\n\n",
];

const ALL_PHRASES = [...INTERACTIVE_PHRASES, ...HUMAN_PHRASES, ...GIT_PHRASES, ...INNOCENT_PHRASES];

/** Text that mixes spec-named signals with arbitrary free-form strings. */
const textArb: fc.Arbitrary<string> = fc.oneof(
  fc.string(),
  fc.array(fc.constantFrom(...ALL_PHRASES), { maxLength: 5 }).map((parts) => parts.join("\n")),
  fc
    .tuple(fc.string(), fc.constantFrom(...ALL_PHRASES), fc.string())
    .map(([a, phrase, b]) => `${a}${phrase}${b}`),
  // Case-mangled variants, since matching is case-insensitive in both directions.
  fc
    .tuple(fc.constantFrom(...ALL_PHRASES), fc.boolean())
    .map(([phrase, upper]) => (upper ? phrase.toUpperCase() : phrase.toLowerCase())),
);

const sectionArb: fc.Arbitrary<Section> = fc.record({ heading: textArb, body: textArb });

const sectionsArb: fc.Arbitrary<Section[]> = fc.array(sectionArb, { maxLength: 12 });

const snapshot = (sections: readonly Section[]): string => JSON.stringify(sections);

describe("classifyClaudeMdSections: total and well-shaped", () => {
  it("never throws for an arbitrary array of sections", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        expect(() => classifyClaudeMdSections(sections)).not.toThrow();
      }),
    );
  });

  it("returns exactly one result per input section", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        expect(classifyClaudeMdSections(sections)).toHaveLength(sections.length);
      }),
    );
  });

  it('every verdict is exactly "keep" or "drop"', () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        for (const r of classifyClaudeMdSections(sections)) {
          expect(["keep", "drop"]).toContain(r.verdict);
        }
      }),
    );
  });
});

describe("classifyClaudeMdSections: the reason invariant", () => {
  it("every drop has a non-empty string reason and every keep has no reason property", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        for (const r of classifyClaudeMdSections(sections)) {
          const hasReason = Object.prototype.hasOwnProperty.call(r, "reason");
          if (r.verdict === "drop") {
            expect(hasReason).toBe(true);
            expect(typeof r.reason).toBe("string");
            expect((r.reason as string).trim().length).toBeGreaterThan(0);
          } else {
            // "no `reason` property at all", not merely `undefined`.
            expect(hasReason).toBe(false);
            expect("reason" in r).toBe(false);
          }
        }
      }),
    );
  });
});

describe("classifyClaudeMdSections: heading and body round-trip", () => {
  it("carries `heading` and `body` through unchanged, in order", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        const results = classifyClaudeMdSections(sections);
        for (const [i, section] of sections.entries()) {
          expect(results[i]?.heading).toBe(section.heading);
          expect(results[i]?.body).toBe(section.body);
        }
      }),
    );
  });
});

describe("classifyClaudeMdSections: purity", () => {
  it("is deterministic: the same input gives the same output", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        const first = classifyClaudeMdSections(sections);
        const second = classifyClaudeMdSections(sections);
        expect(second).toStrictEqual(first);
      }),
    );
  });

  it("never mutates the input sections", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        const before = snapshot(sections);
        classifyClaudeMdSections(sections);
        expect(snapshot(sections)).toBe(before);
        for (const s of sections) {
          expect("verdict" in s).toBe(false);
          expect("reason" in s).toBe(false);
        }
      }),
    );
  });
});

describe("classifyClaudeMdSections: sections are judged independently", () => {
  it("gives each section the same result in a list as it gets alone", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        const together = classifyClaudeMdSections(sections);
        for (const [i, section] of sections.entries()) {
          const alone = classifyClaudeMdSections([section]);
          expect(alone).toHaveLength(1);
          expect(together[i]).toStrictEqual(alone[0]);
        }
      }),
    );
  });

  it("is unaffected by the other sections around it", () => {
    fc.assert(
      fc.property(sectionsArb, sectionArb, sectionsArb, (before, target, after) => {
        const alone = classifyClaudeMdSections([target])[0];
        const embedded = classifyClaudeMdSections([...before, target, ...after])[before.length];
        expect(embedded).toStrictEqual(alone);
      }),
    );
  });

  it("classifying a list equals concatenating the per-section results", () => {
    fc.assert(
      fc.property(sectionsArb, (sections) => {
        const together = classifyClaudeMdSections(sections);
        const piecewise = sections.flatMap((s) => classifyClaudeMdSections([s]));
        expect(together).toStrictEqual(piecewise);
      }),
    );
  });
});

describe("classifyClaudeMdSections: edge shapes", () => {
  it("returns an empty array for an empty list, every time", () => {
    fc.assert(
      fc.property(fc.constant(null), () => {
        expect(classifyClaudeMdSections([])).toEqual([]);
      }),
      { numRuns: 5 },
    );
  });

  it("handles empty headings and empty bodies for any mix", () => {
    const blankish = fc.constantFrom("", " ", "\n", "\t");
    fc.assert(
      fc.property(
        fc.array(fc.record({ heading: blankish, body: blankish }), { maxLength: 6 }),
        (sections) => {
          const results = classifyClaudeMdSections(sections);
          expect(results).toHaveLength(sections.length);
          for (const [i, section] of sections.entries()) {
            const result = results[i];
            if (result === undefined) throw new Error("expected one result per section");
            // Blank text names none of the three families, so it is kept.
            expect(result.verdict).toBe("keep");
            expect("reason" in result).toBe(false);
            expect(result.heading).toBe(section.heading);
            expect(result.body).toBe(section.body);
          }
        },
      ),
    );
  });
});

/**
 * Deliberately not asserted as properties:
 *  - Which family a given arbitrary string falls into: the spec describes the
 *    families in prose, not as an enumerable signal list, so a generated
 *    string cannot be labelled keep-or-drop from the spec alone. The
 *    family-order and per-family assertions live in the adversarial file,
 *    against phrasings the spec itself names.
 *  - The wording of `reason` beyond "non-empty string".
 *  - Behaviour for inputs violating the declared `Section` type.
 */

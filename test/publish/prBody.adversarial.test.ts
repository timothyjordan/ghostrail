import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../src/loop/index.js";
import { GHOSTRAIL_MARKER, prBody } from "../../src/publish/index.js";

/**
 * Oracle: the TJ-1537 spec for `prBody` only. Nothing here was derived from the
 * implementation.
 *
 * The spec fixes the ORDER of four parts and the exact text of the headings,
 * the rule, the factory-run line and the marker. It deliberately does NOT fix
 * the blank-line padding between parts, so every assertion below works on
 * positions, whole lines, and substrings rather than on one golden string.
 */

const WHAT_CHANGED = "## What changed";
const HOW_TO_TEST = "## How to test";
const RULE = "---";

/** A plain item with no url, so the footer is just the factory-run line. */
function item(overrides: Partial<WorkItem> = {}): WorkItem {
  return { id: "TJ-123", title: "A title", ...overrides };
}

function lines(body: string): string[] {
  return body.split("\n");
}

function factoryLine(id: string): string {
  return `Factory run for ${id}.`;
}

describe("prBody: the four parts come out in the spec order", () => {
  const summary = "Rewrote the widget so it stops eating events.";
  const testPlan = "Run the widget demo and click the button twice.";

  it("places what-changed, how-to-test, the rule, the footer and the marker in that order", () => {
    const body = prBody(item({ url: "https://linear.app/x/issue/TJ-123" }), summary, testPlan);

    const posWhatChanged = body.indexOf(WHAT_CHANGED);
    const posSummary = body.indexOf(summary);
    const posHowToTest = body.indexOf(HOW_TO_TEST);
    const posTestPlan = body.indexOf(testPlan);
    const posRule = body.indexOf(`\n${RULE}\n`);
    const posFooter = body.indexOf(factoryLine("TJ-123"));
    const posMarker = body.lastIndexOf(GHOSTRAIL_MARKER);

    // Every part is actually present before we compare positions.
    for (const pos of [
      posWhatChanged,
      posSummary,
      posHowToTest,
      posTestPlan,
      posRule,
      posFooter,
      posMarker,
    ]) {
      expect(pos).toBeGreaterThanOrEqual(0);
    }

    expect(posWhatChanged).toBeLessThan(posSummary);
    expect(posSummary).toBeLessThan(posHowToTest);
    expect(posHowToTest).toBeLessThan(posTestPlan);
    expect(posTestPlan).toBeLessThan(posRule);
    expect(posRule).toBeLessThan(posFooter);
    expect(posFooter).toBeLessThan(posMarker);
  });

  it("keeps the same order when there is no test plan", () => {
    const url = "https://linear.app/x/issue/TJ-123";
    const body = prBody(item({ url }), summary);

    const posWhatChanged = body.indexOf(WHAT_CHANGED);
    const posSummary = body.indexOf(summary);
    const posRule = body.indexOf(`\n${RULE}\n`);
    const posFooter = body.indexOf(factoryLine("TJ-123"));
    const posUrl = body.indexOf(url);
    const posMarker = body.lastIndexOf(GHOSTRAIL_MARKER);

    expect(posWhatChanged).toBeGreaterThanOrEqual(0);
    expect(posRule).toBeGreaterThanOrEqual(0);
    expect(posWhatChanged).toBeLessThan(posSummary);
    expect(posSummary).toBeLessThan(posRule);
    expect(posRule).toBeLessThan(posFooter);
    expect(posFooter).toBeLessThan(posUrl);
    expect(posUrl).toBeLessThan(posMarker);
  });

  it("puts the url on its own line, after the factory-run line", () => {
    const url = "https://linear.app/team/issue/TJ-123/a-title";
    const body = prBody(item({ url }), summary, testPlan);

    const all = lines(body);
    expect(all).toContain(url);
    expect(all.indexOf(url)).toBeGreaterThan(all.indexOf(factoryLine("TJ-123")));
  });

  it("names the item id verbatim in the factory-run line", () => {
    const body = prBody(item({ id: "ABC-9999" }), summary, testPlan);
    expect(lines(body)).toContain("Factory run for ABC-9999.");
  });
});

describe("prBody: the how-to-test section is all-or-nothing", () => {
  const summary = "Made the thing work.";

  it("renders the heading and the trimmed plan for a real test plan", () => {
    const body = prBody(item(), summary, "  pnpm test:unit -- widget  ");
    expect(lines(body)).toContain(HOW_TO_TEST);
    expect(body).toContain("pnpm test:unit -- widget");
    expect(body).not.toContain("  pnpm test:unit -- widget  ");
  });

  it("omits the whole section, heading included, when the plan is absent", () => {
    const body = prBody(item(), summary);
    expect(body).not.toContain(HOW_TO_TEST);
    expect(body).not.toContain("How to test");
  });

  it("omits the whole section for an empty-string plan", () => {
    const body = prBody(item(), summary, "");
    expect(body).not.toContain(HOW_TO_TEST);
    expect(body).not.toContain("How to test");
  });

  it("omits the whole section for a spaces-only plan", () => {
    const body = prBody(item(), summary, "     ");
    expect(body).not.toContain(HOW_TO_TEST);
  });

  it("omits the whole section for a plan of newlines and tabs", () => {
    const body = prBody(item(), summary, "\n\n\t  \r\n  ");
    expect(body).not.toContain(HOW_TO_TEST);
  });

  it("produces the identical body for an absent, empty and whitespace-only plan", () => {
    const withNothing = prBody(item({ url: "https://example.test/1" }), summary);
    const withEmpty = prBody(item({ url: "https://example.test/1" }), summary, "");
    const withBlank = prBody(item({ url: "https://example.test/1" }), summary, "   \n\t ");

    expect(withEmpty).toBe(withNothing);
    expect(withBlank).toBe(withNothing);
  });
});

describe("prBody: the what-changed heading is unconditional", () => {
  it("keeps the heading for an empty summary", () => {
    const body = prBody(item(), "");
    expect(lines(body)).toContain(WHAT_CHANGED);
  });

  it("keeps the heading for a whitespace-only summary", () => {
    const body = prBody(item(), "  \n\t\n  ");
    expect(lines(body)).toContain(WHAT_CHANGED);
  });

  it("keeps the heading, the footer and the marker even with an empty summary and no plan", () => {
    const body = prBody(item({ id: "TJ-777" }), "");
    expect(lines(body)).toContain(WHAT_CHANGED);
    expect(lines(body)).toContain("Factory run for TJ-777.");
    expect(body.trimEnd().endsWith(GHOSTRAIL_MARKER)).toBe(true);
  });

  it("produces the same body for an empty and a whitespace-only summary", () => {
    expect(prBody(item(), "   \n\t ")).toBe(prBody(item(), ""));
  });
});

describe("prBody: the summary is trimmed at the ends and otherwise passed through byte for byte", () => {
  it("strips leading and trailing whitespace only", () => {
    const raw = "\n\n\t  Fixed the parser.  \t\n\n";
    const body = prBody(item(), raw);
    expect(body).toContain("Fixed the parser.");
    expect(body).not.toContain(raw);
    expect(body).not.toContain("\t  Fixed the parser.");
    expect(body).not.toContain("Fixed the parser.  \t");
  });

  it("preserves markdown bullets exactly", () => {
    const summary = ["- Added the flag.", "- Wired it into the runner.", "- Documented it."].join(
      "\n",
    );
    const body = prBody(item(), summary);
    expect(body).toContain(summary);
  });

  it("preserves nested lists and their indentation", () => {
    const summary = [
      "- Top level",
      "  - Nested once",
      "    - Nested twice",
      "- Back to the top",
    ].join("\n");
    const body = prBody(item(), summary);
    expect(body).toContain(summary);
  });

  it("preserves a code fence that contains blank lines", () => {
    const summary = [
      "Here is the shape of it.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "That is all.",
    ].join("\n");
    const body = prBody(item(), summary);
    expect(body).toContain(summary);
  });

  it("preserves runs of blank lines inside the summary", () => {
    const summary = "First paragraph.\n\n\n\nSecond paragraph.";
    const body = prBody(item(), summary);
    expect(body).toContain(summary);
  });

  it("preserves trailing whitespace on interior lines (only the ends are trimmed)", () => {
    const summary = "Line one.   \nLine two.";
    const body = prBody(item(), summary);
    expect(body).toContain(summary);
  });
});

describe("prBody: prose that looks like ghostrail own structure does not break the structure", () => {
  it("does not gain a real test-plan section because the summary mentions the heading", () => {
    const summary = 'The old body used to print a bare "## How to test" heading over nothing.';
    const body = prBody(item(), summary);

    // The literal text survives inside the summary...
    expect(body).toContain(summary);
    // ...but no line is the heading itself, because no test plan was given.
    expect(lines(body)).not.toContain(HOW_TO_TEST);
  });

  it("keeps the summary ahead of the real footer even when the summary contains a rule", () => {
    const summary = "Before:\n\n---\n\nAfter: the footer is now separated.";
    const body = prBody(item({ id: "TJ-500" }), summary);

    expect(body).toContain(summary);
    const summaryEnd = body.indexOf(summary) + summary.length;
    expect(body.indexOf(factoryLine("TJ-500"))).toBeGreaterThanOrEqual(summaryEnd);
  });

  it("keeps the marker last even when the summary itself contains the marker", () => {
    const summary = `We look for ${GHOSTRAIL_MARKER} to recognize our own PRs.`;
    const body = prBody(item(), summary);

    expect(body).toContain(summary);
    const trimmed = body.trimEnd();
    expect(trimmed.endsWith(GHOSTRAIL_MARKER)).toBe(true);
    expect(trimmed.lastIndexOf(GHOSTRAIL_MARKER)).toBe(trimmed.length - GHOSTRAIL_MARKER.length);
    // The copy inside the prose is a different, earlier occurrence.
    expect(trimmed.indexOf(GHOSTRAIL_MARKER)).toBeLessThan(trimmed.lastIndexOf(GHOSTRAIL_MARKER));
  });

  it("keeps the marker last even when the test plan itself contains the marker", () => {
    const body = prBody(item(), "A summary.", `grep -F '${GHOSTRAIL_MARKER}' body.md`);
    const trimmed = body.trimEnd();
    expect(trimmed.endsWith(GHOSTRAIL_MARKER)).toBe(true);
    expect(trimmed.lastIndexOf(GHOSTRAIL_MARKER)).toBe(trimmed.length - GHOSTRAIL_MARKER.length);
  });

  it("keeps the real footer after a test plan that mentions the what-changed heading", () => {
    const testPlan = 'Check that "## What changed" is still printed for an empty summary.';
    const body = prBody(item({ id: "TJ-601" }), "A summary.", testPlan);

    expect(body).toContain(testPlan);
    expect(body.indexOf(testPlan)).toBeLessThan(body.indexOf(factoryLine("TJ-601")));
    // The first what-changed heading is still the real one, at the top.
    expect(body.indexOf(WHAT_CHANGED)).toBeLessThan(body.indexOf(testPlan));
  });
});

describe("prBody: the rule separates the footer from the agent prose", () => {
  const summary = "Plain prose with no rules in it.";
  const testPlan = "Plain plan with no rules in it.";

  it("emits exactly one rule line for prose that contains none", () => {
    const body = prBody(item(), summary, testPlan);
    expect(lines(body).filter((line) => line === RULE)).toHaveLength(1);
  });

  it("puts the rule after the prose and before the factory-run line", () => {
    const body = prBody(item({ id: "TJ-42" }), summary, testPlan);
    const all = lines(body);
    const ruleAt = all.indexOf(RULE);

    expect(ruleAt).toBeGreaterThan(all.indexOf(testPlan));
    expect(ruleAt).toBeLessThan(all.indexOf(factoryLine("TJ-42")));
  });

  it("leaves a blank line before the rule so markdown renders a rule, not a heading", () => {
    // A `---` line pressed directly against the line above it is a setext H2 in
    // markdown, which would turn the last line of the agent prose into a
    // heading instead of ruling off the footer. The spec calls this a rule.
    const body = prBody(item(), summary, testPlan);
    const all = lines(body);
    const ruleAt = all.indexOf(RULE);

    expect(ruleAt).toBeGreaterThan(0);
    expect(all[ruleAt - 1]).toBe("");
  });
});

describe("prBody: the url line", () => {
  it("is present for a non-empty url", () => {
    const url = "https://linear.app/acme/issue/TJ-9/thing";
    const body = prBody(item({ url }), "A summary.");
    expect(lines(body)).toContain(url);
  });

  it("is absent when the item has no url", () => {
    const body = prBody(item(), "A summary with no links.", "A plan with no links.");
    expect(body).not.toContain("http");
  });

  it("is absent for an empty-string url: the body matches the one with no url at all", () => {
    const withEmpty = prBody(item({ url: "" }), "A summary.", "A plan.");
    const withNone = prBody(item(), "A summary.", "A plan.");
    expect(withEmpty).toBe(withNone);
  });

  it("does not leave a stray blank footer line for an empty-string url", () => {
    const body = prBody(item({ id: "TJ-8", url: "" }), "A summary.");
    const all = lines(body.trimEnd());
    const footerAt = all.indexOf("Factory run for TJ-8.");
    // Only the marker follows the footer line.
    expect(all.slice(footerAt + 1).filter((line) => line !== "")).toEqual([GHOSTRAIL_MARKER]);
  });
});

describe("prBody: the marker is always last", () => {
  const cases: Array<[string, () => string]> = [
    ["a full body", () => prBody(item({ url: "https://example.test/1" }), "S", "P")],
    ["no test plan", () => prBody(item({ url: "https://example.test/1" }), "S")],
    ["no url", () => prBody(item(), "S", "P")],
    ["empty summary and nothing else", () => prBody(item(), "")],
    ["a summary that is only the marker", () => prBody(item(), GHOSTRAIL_MARKER)],
    ["a summary ending in a code fence", () => prBody(item(), ["```", "x", "```"].join("\n"))],
  ];

  for (const [name, build] of cases) {
    it(`ends with the marker: ${name}`, () => {
      const body = build();
      expect(body.trimEnd().endsWith(GHOSTRAIL_MARKER)).toBe(true);
    });
  }

  it("has nothing but optional trailing whitespace after the marker", () => {
    const body = prBody(item({ url: "https://example.test/1" }), "S", "P");
    const after = body.slice(body.lastIndexOf(GHOSTRAIL_MARKER) + GHOSTRAIL_MARKER.length);
    expect(after.trim()).toBe("");
  });
});

describe("prBody: determinism, purity and total-ness", () => {
  it("returns the same string for the same inputs", () => {
    const workItem = item({ url: "https://example.test/1" });
    const first = prBody(workItem, "  A summary.  ", " A plan. ");
    const second = prBody(workItem, "  A summary.  ", " A plan. ");
    const third = prBody({ ...workItem }, "  A summary.  ", " A plan. ");

    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("does not mutate the item argument", () => {
    const original: WorkItem = {
      id: "TJ-1",
      title: "A title",
      url: "https://example.test/1",
      description: "A description.",
    };
    const snapshot = structuredClone(original);

    prBody(original, "  summary  ", "  plan  ");

    expect(original).toEqual(snapshot);
    expect(Object.keys(original)).toEqual(Object.keys(snapshot));
  });

  it("does not mutate an item that has no optional fields", () => {
    const original: WorkItem = { id: "TJ-2", title: "T" };
    const snapshot = structuredClone(original);

    prBody(original, "");

    expect(original).toEqual(snapshot);
    expect("url" in original).toBe(false);
    expect("description" in original).toBe(false);
  });

  it("never throws on hostile but well-typed inputs", () => {
    const hostile: Array<[WorkItem, string, string | undefined]> = [
      [{ id: "", title: "" }, "", ""],
      [{ id: "\n", title: "\n" }, "\n", "\n"],
      [{ id: "TJ-1", title: "T", url: "not a url" }, "   ", " "],
      [{ id: "\u{1F680}", title: "\u{1F680}" }, "\u{1F468}\u200D\u{1F4BB}", undefined],
      [{ id: "TJ-1", title: "T" }, "x".repeat(200000), "y".repeat(50000)],
      [{ id: RULE, title: WHAT_CHANGED, url: GHOSTRAIL_MARKER }, HOW_TO_TEST, RULE],
      [{ id: "TJ-1", title: "T", description: "d" }, "\r\n\r\n", "\r"],
    ];

    for (const [workItem, summary, testPlan] of hostile) {
      expect(() => prBody(workItem, summary, testPlan)).not.toThrow();
      expect(typeof prBody(workItem, summary, testPlan)).toBe("string");
    }
  });

  it("still ends with the marker for every hostile input", () => {
    const bodies = [
      prBody({ id: "", title: "" }, "", ""),
      prBody({ id: "\n", title: "\n", url: "\n" }, "\n", "\n"),
      prBody({ id: RULE, title: RULE, url: RULE }, RULE, RULE),
    ];
    for (const body of bodies) {
      expect(body.trimEnd().endsWith(GHOSTRAIL_MARKER)).toBe(true);
    }
  });

  // The spec now pins the exact layout: one blank line between every part, the
  // url directly under the factory-run line, no trailing newline after the
  // marker. Written out from the spec, not captured from a run.
  it("matches an exact golden body, with a url and both sections", () => {
    const body = prBody(item({ url: "https://linear.app/t/issue/TJ-123" }), "S", "P");
    expect(body).toBe(
      [
        "## What changed",
        "",
        "S",
        "",
        "## How to test",
        "",
        "P",
        "",
        "---",
        "",
        "Factory run for TJ-123.",
        "https://linear.app/t/issue/TJ-123",
        "",
        GHOSTRAIL_MARKER,
      ].join("\n"),
    );
  });

  it("matches an exact golden body with no url and no test plan", () => {
    expect(prBody(item(), "S")).toBe(
      [
        "## What changed",
        "",
        "S",
        "",
        "---",
        "",
        "Factory run for TJ-123.",
        "",
        GHOSTRAIL_MARKER,
      ].join("\n"),
    );
  });
});

import { describe, expect, it } from "vitest";
import { classifyClaudeMdSections } from "../../src/claude-profile/classify.js";

/**
 * Adversarial tests for `classifyClaudeMdSections`, derived only from the
 * TJ-1530 spec and the declared public surface. The implementation was not
 * read while writing these, and in particular the concrete signal list was
 * never inspected: every phrase below is a phrasing the spec's prose names for
 * its family ("statuslines, keybindings, ... slash commands ... IDE and editor
 * integrations", "ask, confirm, seek permission or approval, prompt the user",
 * "create a branch, commit, push, merge, or open a pull request").
 *
 * Spec guarantees under test:
 *  - one result per input section, same order, `heading`/`body` unchanged
 *  - keep => NO `reason` property at all; drop => non-empty string `reason`
 *  - three families, matched case-insensitively against heading + body joined
 *  - fixed family order: interactive-only, then waits-on-a-human, then git
 *  - the three families give three distinguishable reasons
 *  - never throws; empty list => empty array; empty heading/body handled
 *  - input sections are never mutated; same input => same output
 */

/** Local structural mirror of the exported `Section` shape. */
type Section = { heading: string; body: string };

const clone = (sections: readonly Section[]): string => JSON.stringify(sections);

/** Classify a single section and return its one result. */
function one(section: Section) {
  const results = classifyClaudeMdSections([section]);
  expect(results).toHaveLength(1);
  const [only] = results;
  if (only === undefined) throw new Error("expected one classified section");
  return only;
}

function expectKept(section: Section) {
  const r = one(section);
  expect(r.verdict).toBe("keep");
  // "no `reason` property at all" - absence, not `undefined`.
  expect(Object.prototype.hasOwnProperty.call(r, "reason")).toBe(false);
  expect("reason" in r).toBe(false);
  return r;
}

function expectDropped(section: Section) {
  const r = one(section);
  expect(r.verdict).toBe("drop");
  expect(typeof r.reason).toBe("string");
  expect((r.reason as string).trim().length).toBeGreaterThan(0);
  return r;
}

describe("classifyClaudeMdSections: one result per section, in order", () => {
  it("returns one result per input section in the same order", () => {
    const sections: Section[] = [
      { heading: "Naming", body: "# Naming\n\nPrefer camelCase for locals.\n" },
      { heading: "Approvals", body: "# Approvals\n\nAsk the user before proceeding.\n" },
      { heading: "Statusline", body: "# Statusline\n\nShow the model in the statusline.\n" },
      {
        heading: "Version control",
        body: "# Version control\n\nCreate a branch before writing code.\n",
      },
    ];

    const results = classifyClaudeMdSections(sections);

    expect(results).toHaveLength(sections.length);
    expect(results.map((r) => r.heading)).toEqual(sections.map((s) => s.heading));
    expect(results.map((r) => r.verdict)).toEqual(["keep", "drop", "drop", "drop"]);
  });

  it("preserves heading and body byte-identically, for kept and dropped alike", () => {
    const sections: Section[] = [
      {
        heading: "  Spaced  heading  ",
        body: "#   Spaced  heading  \r\n\ttabs, trailing spaces   \nemoji \u{1F47B}\n\n",
      },
      {
        heading: "ASK THE USER, always",
        body: "line one\r\n\r\n   ASK THE USER first é  \n",
      },
    ];

    const results = classifyClaudeMdSections(sections);

    expect(results[0]?.heading).toBe(sections[0]?.heading);
    expect(results[0]?.body).toBe(sections[0]?.body);
    expect(results[1]?.heading).toBe(sections[1]?.heading);
    expect(results[1]?.body).toBe(sections[1]?.body);
  });

  it("returns an empty array for an empty section list", () => {
    const results = classifyClaudeMdSections([]);
    expect(Array.isArray(results)).toBe(true);
    expect(results).toEqual([]);
  });
});

describe("classifyClaudeMdSections: verdict and reason contract", () => {
  it("a kept section carries no `reason` key", () => {
    const r = expectKept({
      heading: "Naming conventions",
      body: "# Naming conventions\n\nPrefer camelCase for locals and PascalCase for exported types.\nGive functions names that say what they return.\n",
    });
    expect(Object.keys(r)).not.toContain("reason");
  });

  it("a dropped section carries a non-empty string reason", () => {
    const r = expectDropped({
      heading: "Approvals",
      body: "# Approvals\n\nAsk the user before proceeding.\n",
    });
    expect((r.reason as string).length).toBeGreaterThan(0);
  });
});

describe("classifyClaudeMdSections: the interactive-only family", () => {
  const cases: Array<{ label: string; body: string }> = [
    { label: "statusline", body: "Show the current model in the statusline." },
    { label: "keybinding", body: "Rebind the submit keybinding to ctrl+enter." },
    { label: "keyboard shortcut", body: "Use the keyboard shortcut to accept a suggestion." },
    { label: "slash command", body: "Run the /deploy slash command to ship a build." },
    { label: "theme", body: "Set the theme to dark before taking screenshots." },
    { label: "VS Code", body: "Install the VS Code extension for inline diffs." },
    { label: "editor integration", body: "The editor integration shows diffs in a side panel." },
  ];

  it.each(cases)("drops a section about $label", ({ body }) => {
    expectDropped({ heading: "Local setup", body: `# Local setup\n\n${body}\n` });
  });
});

describe("classifyClaudeMdSections: the waits-on-a-human family", () => {
  const cases: Array<{ label: string; body: string }> = [
    { label: "ask the user", body: "Ask the user before touching another repo." },
    { label: "prompt the user", body: "Prompt the user to test the change locally." },
    { label: "explicit permission", body: "Get explicit permission before starting." },
    { label: "user confirmation", body: "Require user confirmation before shipping." },
    { label: "wait for the user", body: "Wait for the user to reply before continuing." },
    { label: "approval", body: "Each change needs its own approval from a person." },
    { label: "confirm", body: "Confirm with a human that the plan looks right." },
  ];

  it.each(cases)("drops a section that $label", ({ body }) => {
    expectDropped({ heading: "Workflow rules", body: `# Workflow rules\n\n${body}\n` });
  });
});

describe("classifyClaudeMdSections: the git family", () => {
  const cases: Array<{ label: string; body: string }> = [
    { label: "create a branch", body: "Create a branch with a meaningful name." },
    { label: "open a pull request", body: "Open a pull request when the work is ready." },
    { label: "push to remote", body: "Push to remote only after all tasks are done." },
    { label: "merge to main", body: "Merge to main once the tests pass." },
    { label: "commit", body: "Make a local commit after each completed todo." },
  ];

  it.each(cases)("drops a section that says to $label", ({ body }) => {
    expectDropped({ heading: "Delivery", body: `# Delivery\n\n${body}\n` });
  });
});

describe("classifyClaudeMdSections: the three families are distinguishable", () => {
  it("gives three different reasons for the three families", () => {
    const [interactive, human, git] = classifyClaudeMdSections([
      { heading: "Statusline", body: "# Statusline\n\nShow the model name in the statusline.\n" },
      { heading: "Approvals", body: "# Approvals\n\nAsk the user before proceeding.\n" },
      { heading: "Delivery", body: "# Delivery\n\nOpen a pull request when the work is ready.\n" },
    ]);

    if (interactive === undefined || human === undefined || git === undefined) {
      throw new Error("expected three classified sections");
    }

    expect(interactive.verdict).toBe("drop");
    expect(human.verdict).toBe("drop");
    expect(git.verdict).toBe("drop");

    const reasons = [interactive.reason, human.reason, git.reason] as string[];
    expect(new Set(reasons).size).toBe(3);
    expect(interactive.reason).not.toBe(human.reason);
    expect(human.reason).not.toBe(git.reason);
    expect(interactive.reason).not.toBe(git.reason);
  });
});

describe("classifyClaudeMdSections: case-insensitive matching, both directions", () => {
  it("drops a section whose body shouts the signal in uppercase", () => {
    expectDropped({
      heading: "Rules",
      body: "# Rules\n\nALWAYS ASK THE USER BEFORE PROCEEDING.\n",
    });
  });

  it("drops a section whose heading uses mixed case", () => {
    expectDropped({
      heading: "Create A Branch First",
      body: "# Create A Branch First\n\nThis is how we work here.\n",
    });
  });

  it("drops an uppercase interactive heading", () => {
    expectDropped({
      heading: "STATUSLINE AND KEYBINDINGS",
      body: "# STATUSLINE AND KEYBINDINGS\n\nSee the config file.\n",
    });
  });

  it("drops a mixed-case git body signal", () => {
    expectDropped({
      heading: "Rules",
      body: "# Rules\n\nOpEn A pUlL rEqUeSt when the work is ready.\n",
    });
  });

  it("reaches the same verdict for a section and its uppercased twin", () => {
    const body = "Prompt the user to test locally before starting anything.";
    const lower = one({ heading: "rules", body });
    const upper = one({ heading: "RULES", body: body.toUpperCase() });
    expect(lower.verdict).toBe("drop");
    expect(upper.verdict).toBe(lower.verdict);
    expect(upper.reason).toBe(lower.reason);
  });
});

describe("classifyClaudeMdSections: heading and body are matched together", () => {
  it("drops when the signal appears only in the heading", () => {
    expectDropped({
      heading: "Slash commands",
      body: "They live in the repo and are documented for the team.\n",
    });
  });

  it("drops when the signal appears only in the body", () => {
    expectDropped({
      heading: "Workflow",
      body: "Push to remote only after everything is finished.\n",
    });
  });

  it("drops a human signal that lives only in the heading", () => {
    expectDropped({
      heading: "Ask the user first",
      body: "That is the rule we follow on this team.\n",
    });
  });

  it("drops a git signal that lives only in the heading", () => {
    expectDropped({
      heading: "Open a pull request when ready",
      body: "Describe what changed and why.\n",
    });
  });
});

describe("classifyClaudeMdSections: fixed family order", () => {
  /**
   * The spec fixes the order (interactive-only, then waits-on-a-human, then
   * git) and says the three families give three distinguishable reasons. To
   * name which family won without reading the signal list, each multi-family
   * section is compared against a single-family control that shares its
   * heading and the exact sentence carrying the winning signal: same family
   * and same matched phrase should yield the same reason.
   */
  const HEADING = "Rules";
  const INTERACTIVE = "Bind the statusline to the current model.";
  const HUMAN = "Ask the user to confirm.";
  const GIT = "Open a pull request when the work is done.";

  const interactiveOnly = one({ heading: HEADING, body: INTERACTIVE });
  const humanOnly = one({ heading: HEADING, body: HUMAN });
  const gitOnly = one({ heading: HEADING, body: GIT });

  it("reports the interactive family when interactive and git both match", () => {
    const r = one({ heading: HEADING, body: `${GIT} ${INTERACTIVE}` });
    expect(r.verdict).toBe("drop");
    expect(r.reason).not.toBe(gitOnly.reason);
    expect(r.reason).toBe(interactiveOnly.reason);
    // The reason names the phrase that matched, so it should name the
    // interactive one that is literally present.
    expect((r.reason as string).toLowerCase()).toContain("statusline");
  });

  it("reports the interactive family when interactive and human both match", () => {
    const r = one({ heading: HEADING, body: `${HUMAN} ${INTERACTIVE}` });
    expect(r.verdict).toBe("drop");
    expect(r.reason).not.toBe(humanOnly.reason);
    expect(r.reason).toBe(interactiveOnly.reason);
  });

  it("reports the human family when human and git both match", () => {
    const r = one({ heading: HEADING, body: `${GIT} ${HUMAN}` });
    expect(r.verdict).toBe("drop");
    expect(r.reason).not.toBe(gitOnly.reason);
    expect(r.reason).toBe(humanOnly.reason);
  });

  it("ignores textual position: the earlier family wins either way round", () => {
    const gitFirst = one({ heading: HEADING, body: `${GIT} ${INTERACTIVE}` });
    const interactiveFirst = one({ heading: HEADING, body: `${INTERACTIVE} ${GIT}` });
    expect(interactiveFirst.reason).toBe(gitFirst.reason);
    expect(gitFirst.reason).not.toBe(gitOnly.reason);
  });

  it("reports the same family when all three match", () => {
    const r = one({ heading: HEADING, body: `${GIT} ${HUMAN} ${INTERACTIVE}` });
    expect(r.verdict).toBe("drop");
    expect(r.reason).toBe(interactiveOnly.reason);
    expect(r.reason).not.toBe(humanOnly.reason);
    expect(r.reason).not.toBe(gitOnly.reason);
  });

  it("is stable across repeated calls for a multi-family section", () => {
    const section: Section = { heading: HEADING, body: `${GIT} ${HUMAN} ${INTERACTIVE}` };
    const first = one(section);
    const second = one(section);
    expect(second.reason).toBe(first.reason);
    expect(second.verdict).toBe(first.verdict);
  });

  it("reports the same family whether the section stands alone or sits in a list", () => {
    const section: Section = { heading: HEADING, body: `${GIT} ${INTERACTIVE}` };
    const alone = one(section);
    const inList = classifyClaudeMdSections([
      { heading: "Naming", body: "Prefer camelCase for locals." },
      section,
      { heading: "Delivery", body: GIT },
    ])[1];
    expect(inList).toStrictEqual(alone);
  });
});

describe("classifyClaudeMdSections: innocent sections survive", () => {
  it("keeps a plain code-style section", () => {
    expectKept({
      heading: "Code style",
      body: "# Code style\n\nPrefer camelCase for locals and PascalCase for exported types.\nKeep functions small and give them names that say what they return.\n",
    });
  });

  it("keeps a naming-conventions section", () => {
    expectKept({
      heading: "Naming conventions",
      body: "# Naming conventions\n\nName a boolean for the state it reports, not the check it performs.\nTest files sit next to the file they cover.\n",
    });
  });

  /**
   * Signals are matched as substrings, so ordinary English words that happen
   * to contain a signal are the sharp edge. None of these sections names a
   * terminal-UI concern, a wait on a human, or git work, so each must be kept.
   */
  const traps: Array<{ label: string; section: Section }> = [
    {
      label: '"task" contains "ask"',
      section: {
        heading: "Task decomposition",
        body: "# Task decomposition\n\nBreak a large task into smaller tasks. Each task lists its own outputs.\n",
      },
    },
    {
      label: '"provides" and "wider" contain "ide"',
      section: {
        heading: "Rendering notes",
        body: "# Rendering notes\n\nThe renderer provides a default layout. Wider screens get two columns.\n",
      },
    },
    {
      label: '"emerge" contains "merge"',
      section: {
        heading: "Emerging patterns",
        body: "# Emerging patterns\n\nPatterns that emerge from repeated use are written down here.\n",
      },
    },
  ];

  it.each(traps)("keeps an innocent section where $label", ({ section }) => {
    expectKept(section);
  });
});

describe("classifyClaudeMdSections: robustness and purity", () => {
  it("handles an empty heading and an empty body without error", () => {
    let results: ReturnType<typeof classifyClaudeMdSections> | undefined;
    expect(() => {
      results = classifyClaudeMdSections([{ heading: "", body: "" }]);
    }).not.toThrow();
    expect(results).toHaveLength(1);
    const [only] = results ?? [];
    if (only === undefined) throw new Error("expected one classified section");
    expect(only.heading).toBe("");
    expect(only.body).toBe("");
    // Empty text matches no family, so the section is kept with no reason.
    expect(only.verdict).toBe("keep");
    expect("reason" in only).toBe(false);
  });

  it("handles an empty heading with a signal-bearing body", () => {
    const r = one({ heading: "", body: "Ask the user before proceeding." });
    expect(r.verdict).toBe("drop");
    expect(r.heading).toBe("");
  });

  it("handles an empty body with a signal-bearing heading", () => {
    const r = one({ heading: "Create a branch first", body: "" });
    expect(r.verdict).toBe("drop");
    expect(r.body).toBe("");
  });

  it("handles whitespace-only and unusual text without throwing", () => {
    expect(() =>
      classifyClaudeMdSections([
        { heading: "   ", body: "\n\n\t\r\n" },
        { heading: "[31m", body: "###### \u{1F47B}‍♂️" },
        { heading: "#".repeat(500), body: "x".repeat(50_000) },
      ]),
    ).not.toThrow();
  });

  it("never mutates the input sections", () => {
    const sections: Section[] = [
      { heading: "Naming", body: "Prefer camelCase for locals." },
      { heading: "Approvals", body: "Ask the user before proceeding." },
      { heading: "", body: "" },
      { heading: "Delivery", body: "Open a pull request when ready." },
    ];
    const before = clone(sections);

    const results = classifyClaudeMdSections(sections);

    expect(clone(sections)).toBe(before);
    for (const s of sections) {
      expect(Object.keys(s).sort()).toEqual(["body", "heading"]);
      expect("verdict" in s).toBe(false);
      expect("reason" in s).toBe(false);
    }
    // Mutating the results must not reach back into the input either.
    const [firstResult] = results;
    if (firstResult === undefined) throw new Error("expected a classified section");
    firstResult.heading = "mutated";
    expect(sections[0]?.heading).toBe("Naming");
  });

  it("is deterministic: the same input gives the same output", () => {
    const sections: Section[] = [
      { heading: "Code style", body: "Prefer camelCase for locals." },
      { heading: "Workflow rules", body: "Get explicit permission before starting." },
      { heading: "Statusline", body: "Show the model name in the statusline." },
      { heading: "Delivery", body: "Merge to main once the tests pass." },
      { heading: "", body: "" },
    ];

    const first = classifyClaudeMdSections(sections);
    const second = classifyClaudeMdSections(sections);

    expect(second).toStrictEqual(first);
  });

  it("does not throw for a large, mixed section list", () => {
    const sections: Section[] = Array.from({ length: 200 }, (_, i) => ({
      heading: i % 2 === 0 ? `Section ${i}` : `Ask the user ${i}`,
      body: i % 3 === 0 ? "Plain prose about naming." : "Create a branch and push to remote.",
    }));
    expect(() => classifyClaudeMdSections(sections)).not.toThrow();
    expect(classifyClaudeMdSections(sections)).toHaveLength(200);
  });
});

/**
 * Ambiguities left untested on purpose:
 *  - The exact wording, casing, or punctuation of each `reason` string: the
 *    spec fixes only that it is non-empty, names the matched phrase and why,
 *    and that the three families are distinguishable from one another.
 *  - Whether results are fresh objects or reuse the input objects: the spec
 *    only forbids mutating the input.
 *  - Behaviour for inputs that violate the declared `Section` type (missing
 *    keys, non-string values): out of contract.
 */

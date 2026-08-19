/**
 * Adversarial tests for `renderPrompt`.
 *
 * Oracle: the TJ-1529 spec text and the declared public surface ONLY. The
 * implementation was never read. Where the spec leaves something genuinely
 * undetermined the case is parked with `it.skip` and a comment saying why,
 * rather than guessed at.
 *
 * The spec sentences these tests lean on hardest:
 *
 *  - "`{{url}}` becomes `item.url`, or the empty string when `url` is absent."
 *  - "`{{description}}` becomes `item.description`, or `NO_DESCRIPTION` when
 *    `description` is absent, an empty string, or only whitespace. A present
 *    description is inserted trimmed at the ends."
 *  - "**Blank counts as absent for `description`.** ... Note this does **not**
 *    apply to `url`, which renders empty when empty, or to `id` and `title`,
 *    which are inserted exactly as given."
 *  - "**Values are inserted raw.** No escaping, no trimming, no truncation."
 *  - "`{{{id}}}` contains an exact `{{id}}` occurrence, so it renders as `{`
 *    followed by the id followed by `}`."
 */
import { describe, expect, it } from "vitest";
import { NO_DESCRIPTION, renderPrompt } from "../../src/agent/prompt.js";

interface WorkItem {
  id: string;
  title: string;
  url?: string;
  description?: string;
}

/** Base item with only the two required fields, so `url`/`description` keys are genuinely absent. */
function item(over: Partial<WorkItem> = {}): WorkItem {
  return { id: "TJ-1529", title: "the issue body reaches the agent", ...over };
}

/** A value packed with `String.prototype.replace` replacement specials. */
const REPLACEMENT_SPECIALS = "a$&b$`c$'d$1e$$f$<g>h";

describe("NO_DESCRIPTION", () => {
  it("is exactly the sentence the spec declares", () => {
    expect(NO_DESCRIPTION).toBe("(no description on the tracker item)");
  });
});

describe("renderPrompt: {{id}}", () => {
  it("substitutes the id", () => {
    expect(renderPrompt("- Issue: {{id}}", item({ id: "TJ-683" }))).toBe("- Issue: TJ-683");
  });

  // "id and title ... are inserted exactly as given" — no blank-as-absent fallback,
  // and "no trimming".
  it("renders an empty id as an empty string, with no fallback text", () => {
    expect(renderPrompt("[{{id}}]", item({ id: "" }))).toBe("[]");
  });

  it("inserts a whitespace-only id exactly as given, untrimmed", () => {
    expect(renderPrompt("[{{id}}]", item({ id: "   " }))).toBe("[   ]");
  });

  it("inserts a padded id exactly as given, untrimmed", () => {
    expect(renderPrompt("[{{id}}]", item({ id: "  TJ-1 \n" }))).toBe("[  TJ-1 \n]");
  });
});

describe("renderPrompt: {{title}}", () => {
  it("substitutes the title", () => {
    expect(renderPrompt("# {{title}}", item({ title: "Fix the loop" }))).toBe("# Fix the loop");
  });

  it("renders an empty title as an empty string, with no fallback text", () => {
    expect(renderPrompt("[{{title}}]", item({ title: "" }))).toBe("[]");
  });

  it("inserts a whitespace-only title exactly as given, untrimmed", () => {
    expect(renderPrompt("[{{title}}]", item({ title: " \t\n " }))).toBe("[ \t\n ]");
  });

  it("inserts a padded title exactly as given, untrimmed", () => {
    expect(renderPrompt("[{{title}}]", item({ title: "  spaced title  " }))).toBe(
      "[  spaced title  ]",
    );
  });
});

describe("renderPrompt: {{url}}", () => {
  it("substitutes a present url", () => {
    expect(renderPrompt("- Link: {{url}}", item({ url: "https://x.test/TJ-1" }))).toBe(
      "- Link: https://x.test/TJ-1",
    );
  });

  it("renders the empty string when the url key is absent", () => {
    expect(renderPrompt("- Link: {{url}}", item())).toBe("- Link: ");
  });

  it("renders the empty string when url is explicitly undefined", () => {
    expect(renderPrompt("- Link: {{url}}", item({ url: undefined }))).toBe("- Link: ");
  });

  // "which renders empty when empty"
  it("renders the empty string when url is an empty string, with no fallback text", () => {
    expect(renderPrompt("- Link: {{url}}", item({ url: "" }))).toBe("- Link: ");
    expect(renderPrompt("{{url}}", item({ url: "" }))).not.toContain(NO_DESCRIPTION);
  });

  // Blank-counts-as-absent is stated for `description` and explicitly disclaimed for
  // `url`; combined with "no trimming", a whitespace-only url survives verbatim.
  it("inserts a whitespace-only url exactly as given, since blank-as-absent is description-only", () => {
    expect(renderPrompt("[{{url}}]", item({ url: "   " }))).toBe("[   ]");
  });

  it("inserts a padded url untrimmed", () => {
    expect(renderPrompt("[{{url}}]", item({ url: " https://x.test/1 " }))).toBe(
      "[ https://x.test/1 ]",
    );
  });

  it("replaces every {{url}} occurrence with the empty string when url is absent", () => {
    expect(renderPrompt("{{url}}|{{url}}|{{url}}", item())).toBe("||");
  });
});

describe("renderPrompt: {{description}}", () => {
  it("substitutes a present description", () => {
    expect(
      renderPrompt("### Description\n{{description}}", item({ description: "Body text" })),
    ).toBe("### Description\nBody text");
  });

  it("falls back to NO_DESCRIPTION when the description key is absent", () => {
    expect(renderPrompt("{{description}}", item())).toBe(NO_DESCRIPTION);
  });

  it("falls back to NO_DESCRIPTION when description is explicitly undefined", () => {
    expect(renderPrompt("{{description}}", item({ description: undefined }))).toBe(NO_DESCRIPTION);
  });

  it("falls back to NO_DESCRIPTION when description is an empty string", () => {
    expect(renderPrompt("{{description}}", item({ description: "" }))).toBe(NO_DESCRIPTION);
  });

  it.each([
    ["spaces", "   "],
    ["tabs", "\t\t"],
    ["newlines", "\n\n\n"],
    ["carriage returns", "\r\n\r\n"],
    ["mixed blank", " \t\r\n \n "],
  ])("falls back to NO_DESCRIPTION when description is only %s", (_label, blank) => {
    expect(renderPrompt("{{description}}", item({ description: blank }))).toBe(NO_DESCRIPTION);
  });

  // "A present description is inserted trimmed at the ends."
  it("trims a present description at both ends", () => {
    expect(renderPrompt("[{{description}}]", item({ description: "  \n\tBody text \n  " }))).toBe(
      "[Body text]",
    );
  });

  // "Trimming applies only at the ends: newlines, markdown, and blank lines inside
  // a description survive intact."
  it("keeps interior newlines and blank lines while trimming the ends", () => {
    const description = "\n\nline one\n\nline two\n   indented\n\n";
    expect(renderPrompt("{{description}}", item({ description }))).toBe(
      "line one\n\nline two\n   indented",
    );
  });

  it("keeps interior markdown, including fences and lists, intact", () => {
    const description = ["## Heading", "", "- a", "- b", "", "```ts", "const x = 1;", "```"].join(
      "\n",
    );
    expect(renderPrompt("{{description}}", item({ description: `\n${description}\n  ` }))).toBe(
      description,
    );
  });

  it("replaces every {{description}} occurrence with the fallback when absent", () => {
    expect(renderPrompt("{{description}}/{{description}}", item())).toBe(
      `${NO_DESCRIPTION}/${NO_DESCRIPTION}`,
    );
  });

  it("inserts a description whose text happens to equal NO_DESCRIPTION as-is", () => {
    expect(renderPrompt("{{description}}", item({ description: NO_DESCRIPTION }))).toBe(
      NO_DESCRIPTION,
    );
  });

  // The motivating case from the spec: TJ-683's body must reach the prompt.
  it("carries the real issue body through, not a link the agent cannot open", () => {
    const description = "Milestone issue, will be broken into sub-issues when started";
    const out = renderPrompt(
      "### Description\n{{description}}\n",
      item({ id: "TJ-683", description }),
    );
    expect(out).toContain(description);
    expect(out).not.toContain(NO_DESCRIPTION);
  });

  // The spec now fixes this: "whitespace" is JavaScript's own notion, the one
  // String.prototype.trim uses, which includes the non-breaking space. The
  // assertion below is the one this file was generated with; only the skip was
  // lifted, once the spec said which reading was intended.
  it("description of only non-breaking spaces counts as blank", () => {
    expect(renderPrompt("{{description}}", item({ description: "\u00a0\u00a0" }))).toBe(
      NO_DESCRIPTION,
    );
  });
});

describe("renderPrompt: every occurrence, anywhere", () => {
  it("replaces every occurrence of each placeholder, not just the first", () => {
    const template = "{{id}} {{id}} {{id}} / {{title}} {{title}} / {{url}} {{url}}";
    const out = renderPrompt(template, item({ id: "A", title: "B", url: "C", description: "D" }));
    expect(out).toBe("A A A / B B / C C");
  });

  it("replaces adjacent placeholders with no separator between them", () => {
    expect(
      renderPrompt("{{id}}{{id}}{{title}}{{url}}", item({ id: "A", title: "B", url: "C" })),
    ).toBe("AABC");
  });

  it("substitutes placeholders inside fenced code blocks", () => {
    const template = ["```bash", "gh issue view {{id}} # {{title}}", "```"].join("\n");
    const out = renderPrompt(template, item({ id: "TJ-7", title: "Ship it" }));
    expect(out).toBe(["```bash", "gh issue view TJ-7 # Ship it", "```"].join("\n"));
  });

  it("substitutes placeholders inside inline code spans", () => {
    expect(renderPrompt("run `{{id}}` now", item({ id: "TJ-7" }))).toBe("run `TJ-7` now");
  });

  it("substitutes placeholders at the very start and very end of the template", () => {
    expect(renderPrompt("{{id}}middle{{title}}", item({ id: "A", title: "B" }))).toBe("AmiddleB");
  });

  it("substitutes a placeholder split across many lines of a larger template", () => {
    const template = [
      "# {{title}}",
      "",
      "- Issue: {{id}}",
      "- Link: {{url}}",
      "",
      "### Description",
      "{{description}}",
      "",
      "Finish {{id}}.",
    ].join("\n");
    const out = renderPrompt(
      template,
      item({ id: "TJ-9", title: "Do the thing", url: "https://x.test/9", description: " body " }),
    );
    expect(out).toBe(
      [
        "# Do the thing",
        "",
        "- Issue: TJ-9",
        "- Link: https://x.test/9",
        "",
        "### Description",
        "body",
        "",
        "Finish TJ-9.",
      ].join("\n"),
    );
  });
});

describe("renderPrompt: brace runs", () => {
  // "{{{id}}} contains an exact {{id}} occurrence, so it renders as `{` followed
  // by the id followed by `}`."
  it("renders {{{id}}} as a brace, the id, and a brace", () => {
    expect(renderPrompt("{{{id}}}", item({ id: "TJ-1" }))).toBe("{TJ-1}");
  });

  it("applies the same reading to the other three placeholders", () => {
    const value = item({ id: "A", title: "B", url: "C", description: "D" });
    expect(renderPrompt("{{{title}}}", value)).toBe("{B}");
    expect(renderPrompt("{{{url}}}", value)).toBe("{C}");
    expect(renderPrompt("{{{description}}}", value)).toBe("{D}");
  });

  it("renders {{{url}}} with the braces kept when url is absent", () => {
    expect(renderPrompt("{{{url}}}", item())).toBe("{}");
  });

  it("renders {{{description}}} with the braces kept when description is absent", () => {
    expect(renderPrompt("{{{description}}}", item())).toBe(`{${NO_DESCRIPTION}}`);
  });

  // Same rule, one brace further out: the earliest exact `{{id}}` occurrence starts
  // at index 2, and nothing re-scans the result.
  it("renders {{{{id}}}} as two braces, the id, and two braces", () => {
    expect(renderPrompt("{{{{id}}}}", item({ id: "TJ-1" }))).toBe("{{TJ-1}}");
  });

  it("leaves a lone opening or closing brace run with no exact placeholder untouched", () => {
    const template = "{{ }} {{{ }}} {} {{}}";
    expect(renderPrompt(template, item())).toBe(template);
  });
});

describe("renderPrompt: unknown placeholders survive verbatim", () => {
  it.each([
    ["{{status}}"],
    ["{{}}"],
    ["{{ id }}"],
    ["{{ID}}"],
    ["{{Id}}"],
    ["{{iD}}"],
    ["{id}"],
    ["{{TITLE}}"],
    ["{{Title}}"],
    ["{{URL}}"],
    ["{{Description}}"],
    ["{{ url }}"],
    ["{{ description }}"],
    ["{{identifier}}"],
    ["{{titles}}"],
    ["{{urls}}"],
    ["{{descriptions}}"],
    ["{{id }}"],
    ["{{ id}}"],
    ["{{id_}}"],
    ["{{_id}}"],
    ["{title}"],
    ["{{node.id}}"],
    ["${id}"],
  ])("leaves %s untouched", (placeholder) => {
    const value = item({ url: "https://x.test/1", description: "body" });
    expect(renderPrompt(placeholder, value)).toBe(placeholder);
  });

  it("leaves unknown placeholders untouched while substituting known ones in the same template", () => {
    const out = renderPrompt(
      "known {{id}} unknown {{status}} {{ id }} {{ID}} known {{title}}",
      item({ id: "A", title: "B" }),
    );
    expect(out).toBe("known A unknown {{status}} {{ id }} {{ID}} known B");
  });
});

describe("renderPrompt: values are inserted, never re-scanned", () => {
  it("does not expand a {{id}} that arrives inside the title", () => {
    const out = renderPrompt("{{title}} / {{id}}", item({ id: "TJ-1", title: "{{id}}" }));
    expect(out).toBe("{{id}} / TJ-1");
  });

  it("does not expand a {{title}} that arrives inside the id", () => {
    const out = renderPrompt("{{id}} / {{title}}", item({ id: "{{title}}", title: "Real title" }));
    expect(out).toBe("{{title}} / Real title");
  });

  it("does not expand placeholders that arrive inside the description", () => {
    const out = renderPrompt(
      "{{description}}",
      item({ id: "TJ-1", url: "https://x.test/1", description: "{{id}} {{url}} {{title}}" }),
    );
    expect(out).toBe("{{id}} {{url}} {{title}}");
  });

  it("does not expand a placeholder that arrives inside the url", () => {
    const out = renderPrompt("{{url}}", item({ id: "TJ-1", url: "https://x.test/{{id}}" }));
    expect(out).toBe("https://x.test/{{id}}");
  });

  // Only placeholders present in the TEMPLATE are substituted ("every occurrence of
  // each, anywhere in the template"). A `{{title}}` formed by gluing an inserted
  // value onto the template tail is not an occurrence in the template, so a
  // sequential replace chain that picks it up would be wrong.
  it("does not substitute a placeholder formed by joining a value to the template tail", () => {
    const out = renderPrompt("{{id}}title}}", item({ id: "{{", title: "Real title" }));
    expect(out).toBe("{{title}}");
    expect(out).not.toContain("Real title");
  });

  it("does not substitute a placeholder formed by joining the template head to a value", () => {
    const out = renderPrompt("{{id}}", item({ id: "trailing {{", title: "Real title" }));
    expect(out).toBe("trailing {{");
  });

  it("does not re-expand the NO_DESCRIPTION fallback or the empty url fallback", () => {
    const out = renderPrompt("{{description}}|{{url}}", item());
    expect(out).toBe(`${NO_DESCRIPTION}|`);
  });
});

describe("renderPrompt: replacement-pattern specials survive verbatim", () => {
  it.each([["id"], ["title"], ["url"], ["description"]] as const)(
    "inserts $ specials in %s literally",
    (field) => {
      const value = item({ id: "x", title: "y", url: "z", description: "w" }) as unknown as Record<
        string,
        string
      >;
      value[field] = REPLACEMENT_SPECIALS;
      const template = `<<{{${field}}}>>`;
      expect(renderPrompt(template, value as unknown as WorkItem)).toBe(
        `<<${REPLACEMENT_SPECIALS}>>`,
      );
    },
  );

  it("keeps $& from duplicating the matched placeholder text", () => {
    const out = renderPrompt("A{{id}}B", item({ id: "$&" }));
    expect(out).toBe("A$&B");
    expect(out).not.toContain("{{id}}");
  });

  it("keeps $` and $' from pulling in the surrounding template", () => {
    const out = renderPrompt("BEFORE{{title}}AFTER", item({ title: "$`|$'" }));
    expect(out).toBe("BEFORE$`|$'AFTER");
    expect(out).not.toContain("BEFOREBEFORE");
    expect(out).not.toContain("AFTERAFTER");
  });

  it("keeps $$ from collapsing to a single dollar sign", () => {
    expect(renderPrompt("{{id}}", item({ id: "$$" }))).toBe("$$");
  });

  it("keeps backslashes in values literal", () => {
    expect(renderPrompt("{{title}}", item({ title: "C:\\path\\n\\\\to" }))).toBe(
      "C:\\path\\n\\\\to",
    );
  });

  it("keeps regex metacharacters in values literal", () => {
    const meta = ".*+?^()[]|{}\\";
    expect(renderPrompt("[{{title}}]", item({ title: meta }))).toBe(`[${meta}]`);
  });
});

describe("renderPrompt: unicode and emoji", () => {
  it("inserts non-ASCII values byte-for-byte", () => {
    const out = renderPrompt(
      "{{id}} {{title}} {{url}} {{description}}",
      item({
        id: "TJ-🚀",
        title: "ñandú 日本語 café",
        url: "https://x.test/ünïcode?q=✅",
        description: "  Ünicode body — αβγ 🎉  ",
      }),
    );
    expect(out).toBe("TJ-🚀 ñandú 日本語 café https://x.test/ünïcode?q=✅ Ünicode body — αβγ 🎉");
  });

  it("keeps surrounding unicode template text intact", () => {
    expect(renderPrompt("『{{id}}』→ ✅", item({ id: "TJ-1" }))).toBe("『TJ-1』→ ✅");
  });

  it("does not split surrogate pairs at value boundaries", () => {
    const out = renderPrompt("{{id}}{{title}}", item({ id: "👩‍💻", title: "👨‍👩‍👧" }));
    expect(out).toBe("👩‍💻👨‍👩‍👧");
    expect([...out]).toEqual([..."👩‍💻👨‍👩‍👧"]);
  });
});

describe("renderPrompt: degenerate templates", () => {
  it("renders an empty template as an empty string", () => {
    expect(renderPrompt("", item({ url: "https://x.test/1", description: "body" }))).toBe("");
  });

  it("renders an empty template as an empty string even when fields are absent", () => {
    expect(renderPrompt("", item())).toBe("");
  });

  it("returns a template with no placeholders unchanged", () => {
    const template = "Just prose.\n\n- a list\n- another\n\n```\ncode\n```\n";
    expect(renderPrompt(template, item())).toBe(template);
  });

  it("returns a whitespace-only template unchanged", () => {
    expect(renderPrompt("  \n\t\n ", item())).toBe("  \n\t\n ");
  });

  it("renders a template that is exactly one placeholder as exactly the value", () => {
    expect(renderPrompt("{{title}}", item({ title: "Only" }))).toBe("Only");
  });
});

describe("renderPrompt: purity", () => {
  it("never mutates the item (deep snapshot and key set)", () => {
    const value: WorkItem = {
      id: "TJ-1",
      title: "Title",
      url: "https://x.test/1",
      description: "  padded body  ",
    };
    const before = structuredClone(value);
    const keysBefore = Object.keys(value);

    renderPrompt("{{id}} {{title}} {{url}} {{description}} {{status}}", value);

    expect(value).toStrictEqual(before);
    expect(Object.keys(value)).toEqual(keysBefore);
    expect(value.description).toBe("  padded body  ");
  });

  it("never adds a description or url key to an item that lacks them", () => {
    const value: WorkItem = { id: "TJ-1", title: "Title" };
    renderPrompt("{{url}} {{description}}", value);
    expect(Object.keys(value).sort()).toEqual(["id", "title"]);
    expect("url" in value).toBe(false);
    expect("description" in value).toBe(false);
  });

  it("works on a frozen item", () => {
    const value = Object.freeze<WorkItem>({ id: "TJ-1", title: "Title" });
    expect(() => renderPrompt("{{id}} {{url}} {{description}}", value)).not.toThrow();
    expect(renderPrompt("{{id}} {{url}} {{description}}", value)).toBe(`TJ-1  ${NO_DESCRIPTION}`);
  });

  it("does not mutate the template string identity or content", () => {
    const template = "{{id}} {{title}}";
    const out = renderPrompt(template, item({ id: "A", title: "B" }));
    expect(template).toBe("{{id}} {{title}}");
    expect(out).not.toBe(template);
  });
});

describe("renderPrompt: determinism", () => {
  it("gives the same output for the same inputs across repeated calls", () => {
    const template = "# {{title}}\n- {{id}}\n- {{url}}\n\n{{description}}\n{{status}}";
    const value = item({ url: "https://x.test/1", description: " body \n more " });
    const first = renderPrompt(template, value);
    expect(renderPrompt(template, value)).toBe(first);
    expect(renderPrompt(template, value)).toBe(first);
  });

  it("gives the same output for two structurally equal but distinct items", () => {
    const template = "{{id}}|{{title}}|{{url}}|{{description}}";
    const a: WorkItem = { id: "TJ-1", title: "T", url: "u", description: "d" };
    const b: WorkItem = { id: "TJ-1", title: "T", url: "u", description: "d" };
    expect(renderPrompt(template, a)).toBe(renderPrompt(template, b));
  });

  it("does not carry state between calls with different items", () => {
    const template = "{{id}}/{{description}}";
    const withBody = renderPrompt(template, item({ id: "A", description: "body" }));
    const withoutBody = renderPrompt(template, item({ id: "B" }));
    const withBodyAgain = renderPrompt(template, item({ id: "A", description: "body" }));
    expect(withBody).toBe("A/body");
    expect(withoutBody).toBe(`B/${NO_DESCRIPTION}`);
    expect(withBodyAgain).toBe(withBody);
  });
});

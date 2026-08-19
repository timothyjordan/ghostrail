import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_DESCRIPTION, renderPrompt } from "../../src/agent/prompt.js";

/**
 * Property tests for `renderPrompt`, derived from the TJ-1529 spec only.
 *
 * The four placeholders are deliberately NOT uniform, and that is the main
 * thing this file pins down:
 *
 *   {{id}}          -> item.id, inserted exactly as given. Blank stays blank.
 *   {{title}}       -> item.title, inserted exactly as given. Blank stays blank.
 *   {{url}}         -> item.url, inserted exactly as given (blank stays blank);
 *                      the empty string only when `url` is absent.
 *   {{description}} -> item.description trimmed at the ends; NO_DESCRIPTION
 *                      when absent, empty, OR whitespace-only.
 *
 * Deliberately NOT asserted (the spec is genuinely silent):
 *  - nested / overlapping brace forms such as `{{{id}}}`, `{{id}` or `{{i{{id}}d}}`;
 *    the spec never says how those parse, so templates below are built from
 *    brace-free literals plus whole placeholder tokens.
 *  - what happens when `item` carries extra keys beyond the four fields.
 */

type WorkItem = {
  id: string;
  title: string;
  url?: string;
  description?: string;
};

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Characters that both `String.prototype.trim` and `\s` agree are whitespace. */
const WHITESPACE_CHARS = [" ", "\t", "\n", "\r", "\f", "\v", "\u00a0", "\u2028", "\u2029"];

/** A non-empty string made only of whitespace. */
const arbWhitespace = fc
  .array(fc.constantFrom(...WHITESPACE_CHARS), { minLength: 1, maxLength: 6 })
  .map((cs) => cs.join(""));

/** Any string, including ones full of braces and dollar signs. */
const arbAny = fc.string();

/** A string with no braces at all, safe to splice around placeholder tokens. */
const arbBraceFree = fc.string().filter((s) => !s.includes("{") && !s.includes("}"));

/** A description the spec considers "present": has at least one non-whitespace char. */
const arbPresentDescription = fc.string().filter((s) => s.trim().length > 0);

/** A description the spec considers "blank": absent is modelled separately. */
const arbBlankDescription = fc.oneof(fc.constant(""), arbWhitespace);

/**
 * Items with all four fields sometimes present, sometimes absent.
 * `fc.record` yields null-prototype objects in fast-check v4, so every produced
 * record is spread into a plain object before use.
 */
const arbItemRaw = fc.record(
  {
    id: arbAny,
    title: arbAny,
    url: arbAny,
    description: arbAny,
  },
  { requiredKeys: ["id", "title"] },
);

const arbItem: fc.Arbitrary<WorkItem> = arbItemRaw.map((r) => ({ ...r }) as WorkItem);

// ---------------------------------------------------------------------------
// Independent oracle, written from the spec
// ---------------------------------------------------------------------------

const KNOWN_TOKENS = ["{{id}}", "{{title}}", "{{url}}", "{{description}}"] as const;

/** Unknown placeholder shapes the spec names explicitly, plus close cousins. */
const UNKNOWN_TOKENS = [
  "{{status}}",
  "{{}}",
  "{{ id }}",
  "{{ID}}",
  "{{Title}}",
  "{{DESCRIPTION}}",
  "{{url }}",
  "{{ description}}",
  "{{id_}}",
] as const;

/** The value the spec says each known token renders as. */
function valueFor(token: (typeof KNOWN_TOKENS)[number], item: WorkItem): string {
  switch (token) {
    case "{{id}}":
      return item.id;
    case "{{title}}":
      return item.title;
    case "{{url}}":
      // Empty only when absent. A present url is inserted raw, blank or not.
      return item.url === undefined ? "" : item.url;
    case "{{description}}": {
      // Blank counts as absent here, and only here.
      const d = item.description;
      return d === undefined || d.trim() === "" ? NO_DESCRIPTION : d.trim();
    }
  }
}

type Segment = { kind: "lit"; text: string } | { kind: "tok"; text: string };

const arbSegment: fc.Arbitrary<Segment> = fc.oneof(
  arbBraceFree.map((text) => ({ kind: "lit", text }) as Segment),
  fc
    .constantFrom(...KNOWN_TOKENS, ...UNKNOWN_TOKENS)
    .map((text) => ({ kind: "tok", text }) as Segment),
);

const arbSegments = fc.array(arbSegment, { maxLength: 12 });

function buildTemplate(segments: readonly Segment[]): string {
  return segments.map((s) => s.text).join("");
}

function expectedRender(segments: readonly Segment[], item: WorkItem): string {
  return segments
    .map((s) => {
      if (s.kind === "lit") return s.text;
      const known = KNOWN_TOKENS.find((k) => k === s.text);
      return known ? valueFor(known, item) : s.text; // unknown tokens survive verbatim
    })
    .join("");
}

// ---------------------------------------------------------------------------

describe("renderPrompt", () => {
  it("exposes the exact NO_DESCRIPTION text the spec names", () => {
    expect(NO_DESCRIPTION).toBe("(no description on the tracker item)");
  });

  // -- 1. totality -----------------------------------------------------------

  it("never throws, for any template and any item", () => {
    fc.assert(
      fc.property(arbAny, arbItem, (template, item) => {
        const out = renderPrompt(template, item);
        expect(typeof out).toBe("string");
      }),
    );
  });

  // -- 2. purity -------------------------------------------------------------

  it("never mutates the item argument", () => {
    fc.assert(
      fc.property(arbSegments, arbItem, (segments, item) => {
        const before = { ...item };
        const beforeKeys = Object.keys(item).sort();
        renderPrompt(buildTemplate(segments), item);
        expect({ ...item }).toEqual(before);
        expect(Object.keys(item).sort()).toEqual(beforeKeys);
      }),
    );
  });

  // -- 3. determinism --------------------------------------------------------

  it("is deterministic: same inputs always give the same output", () => {
    fc.assert(
      fc.property(arbSegments, arbItem, (segments, item) => {
        const template = buildTemplate(segments);
        const a = renderPrompt(template, item);
        const b = renderPrompt(template, item);
        const c = renderPrompt(template, { ...item });
        expect(b).toBe(a);
        expect(c).toBe(a);
      }),
    );
  });

  // -- 4. templates with nothing to substitute -------------------------------

  it('returns a template containing no "{{" byte-identically', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !s.includes("{{")),
        arbItem,
        (template, item) => {
          expect(renderPrompt(template, item)).toBe(template);
        },
      ),
    );
  });

  it("renders an empty template as an empty string, for every item", () => {
    fc.assert(
      fc.property(arbItem, (item) => {
        expect(renderPrompt("", item)).toBe("");
      }),
    );
  });

  // -- 5. {{id}}: inserted exactly as given, blank included -------------------

  it("substitutes {{id}} with item.id exactly, including empty and whitespace-only ids", () => {
    fc.assert(
      fc.property(
        fc.oneof(arbAny, fc.constant(""), arbWhitespace),
        arbBraceFree,
        arbBraceFree,
        (id, before, after) => {
          const item: WorkItem = { id, title: "T" };
          expect(renderPrompt(`${before}{{id}}${after}`, item)).toBe(`${before}${id}${after}`);
        },
      ),
    );
  });

  it("leaves an empty id empty and a whitespace-only id untrimmed (no NO_DESCRIPTION-style fallback)", () => {
    expect(renderPrompt("[{{id}}]", { id: "", title: "T" })).toBe("[]");
    fc.assert(
      fc.property(arbWhitespace, (ws) => {
        expect(renderPrompt("[{{id}}]", { id: ws, title: "T" })).toBe(`[${ws}]`);
      }),
    );
  });

  // -- 6. {{title}}: inserted exactly as given, blank included ----------------

  it("substitutes {{title}} with item.title exactly, including empty and whitespace-only titles", () => {
    fc.assert(
      fc.property(
        fc.oneof(arbAny, fc.constant(""), arbWhitespace),
        arbBraceFree,
        arbBraceFree,
        (title, before, after) => {
          const item: WorkItem = { id: "TJ-1", title };
          expect(renderPrompt(`${before}{{title}}${after}`, item)).toBe(
            `${before}${title}${after}`,
          );
        },
      ),
    );
  });

  it("leaves an empty title empty and a whitespace-only title untrimmed", () => {
    expect(renderPrompt("[{{title}}]", { id: "TJ-1", title: "" })).toBe("[]");
    fc.assert(
      fc.property(arbWhitespace, (ws) => {
        expect(renderPrompt("[{{title}}]", { id: "TJ-1", title: ws })).toBe(`[${ws}]`);
      }),
    );
  });

  // -- 7. {{url}}: empty when ABSENT; a present value is raw, blank or not ----

  it("substitutes {{url}} with a present item.url exactly, including empty and whitespace-only urls", () => {
    fc.assert(
      fc.property(fc.oneof(arbAny, fc.constant(""), arbWhitespace), (url) => {
        const item: WorkItem = { id: "TJ-1", title: "T", url };
        expect(renderPrompt("- Link: {{url}}", item)).toBe(`- Link: ${url}`);
      }),
    );
  });

  it("substitutes {{url}} with the empty string when url is absent, and never with NO_DESCRIPTION", () => {
    fc.assert(
      fc.property(arbBraceFree, arbBraceFree, (before, after) => {
        const item: WorkItem = { id: "TJ-1", title: "T" };
        const out = renderPrompt(`${before}{{url}}${after}`, item);
        expect(out).toBe(`${before}${after}`);
        expect(out).not.toContain(NO_DESCRIPTION);
      }),
    );
  });

  it("treats a blank url as a value, not as absent: it renders blank, not NO_DESCRIPTION", () => {
    expect(renderPrompt("{{url}}", { id: "TJ-1", title: "T", url: "" })).toBe("");
    fc.assert(
      fc.property(arbWhitespace, (ws) => {
        const out = renderPrompt("{{url}}", { id: "TJ-1", title: "T", url: ws });
        expect(out).toBe(ws);
        expect(out).not.toBe(NO_DESCRIPTION);
      }),
    );
  });

  // -- 8. {{description}}: absent OR blank -> NO_DESCRIPTION; present -> trimmed

  it("substitutes {{description}} with NO_DESCRIPTION when the description is absent, empty, or whitespace-only", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(undefined), arbBlankDescription),
        arbBraceFree,
        arbBraceFree,
        (description, before, after) => {
          const item: WorkItem =
            description === undefined
              ? { id: "TJ-1", title: "T" }
              : { id: "TJ-1", title: "T", description };
          expect(renderPrompt(`${before}{{description}}${after}`, item)).toBe(
            `${before}${NO_DESCRIPTION}${after}`,
          );
        },
      ),
    );
  });

  it("substitutes {{description}} with the value trimmed at the ends, preserving interior content", () => {
    fc.assert(
      fc.property(arbPresentDescription, arbWhitespace, arbWhitespace, (body, lead, trail) => {
        const item: WorkItem = { id: "TJ-1", title: "T", description: `${lead}${body}${trail}` };
        const out = renderPrompt("### Description\n{{description}}", item);
        expect(out).toBe(`### Description\n${body.trim()}`);
      }),
    );
  });

  it("keeps newlines and markdown inside a multi-line description", () => {
    const description = "  line one\n\n  - a **bold** bullet\n\n```ts\nconst x = 1;\n```  ";
    expect(renderPrompt("{{description}}", { id: "TJ-1", title: "T", description })).toBe(
      description.trim(),
    );
  });

  // -- 9. every occurrence ---------------------------------------------------

  it("replaces every occurrence: N copies of a placeholder yield N copies of the value", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...KNOWN_TOKENS),
        fc.integer({ min: 0, max: 8 }),
        arbBraceFree,
        arbItem,
        (token, n, sep, item) => {
          const template = Array.from({ length: n }, () => token).join(sep);
          const expected = Array.from({ length: n }, () => valueFor(token, item)).join(sep);
          expect(renderPrompt(template, item)).toBe(expected);
        },
      ),
    );
  });

  // -- 10. unknown placeholders ---------------------------------------------

  it("leaves unknown placeholder names untouched", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...UNKNOWN_TOKENS),
        arbBraceFree,
        arbBraceFree,
        arbItem,
        (token, before, after, item) => {
          expect(renderPrompt(`${before}${token}${after}`, item)).toBe(`${before}${token}${after}`);
        },
      ),
    );
  });

  // -- 11. no re-substitution ------------------------------------------------

  it("does not re-scan inserted values: a field whose value is itself a placeholder renders literally", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...KNOWN_TOKENS),
        fc.constantFrom(...KNOWN_TOKENS),
        (renderedToken, payloadToken) => {
          const item: WorkItem = {
            id: "TJ-REAL-ID",
            title: "REAL TITLE",
            url: "https://example.test/real",
            description: "REAL DESCRIPTION",
          };
          // Point exactly one field at another placeholder's literal text.
          switch (renderedToken) {
            case "{{id}}":
              item.id = payloadToken;
              break;
            case "{{title}}":
              item.title = payloadToken;
              break;
            case "{{url}}":
              item.url = payloadToken;
              break;
            case "{{description}}":
              item.description = payloadToken;
              break;
          }
          expect(renderPrompt(renderedToken, item)).toBe(payloadToken);
        },
      ),
    );
  });

  it('renders a title of literal "{{id}}" as "{{id}}", not as the id', () => {
    const item: WorkItem = { id: "TJ-683", title: "{{id}}" };
    expect(renderPrompt("{{title}}", item)).toBe("{{id}}");
    expect(renderPrompt("{{title}}", item)).not.toBe("TJ-683");
  });

  // -- 12. regex-replacement specials ---------------------------------------

  it("inserts values containing $&, $`, $', $1 and $$ verbatim", () => {
    const specials = fc.constantFrom(
      "$&",
      "$`",
      "$'",
      "$1",
      "$$",
      "$0",
      "cost: $5 and $& and $' and $`",
      "a$&b$1c$$d",
    );
    fc.assert(
      fc.property(specials, arbBraceFree, arbBraceFree, (value, before, after) => {
        const item: WorkItem = {
          id: value,
          title: value,
          url: value,
          description: value,
        };
        for (const token of KNOWN_TOKENS) {
          expect(renderPrompt(`${before}${token}${after}`, item)).toBe(
            `${before}${valueFor(token, item)}${after}`,
          );
        }
        // Specifically: no capture-group or match expansion leaked in.
        expect(renderPrompt("{{id}}", item)).toBe(value);
      }),
    );
  });

  // -- 13. the whole thing at once ------------------------------------------

  it("matches an independent spec oracle on mixed templates of literals and placeholders", () => {
    fc.assert(
      fc.property(arbSegments, arbItem, (segments, item) => {
        expect(renderPrompt(buildTemplate(segments), item)).toBe(expectedRender(segments, item));
      }),
    );
  });

  it("substitutes placeholders inside code fences too", () => {
    fc.assert(
      fc.property(arbItem, (item) => {
        const template = "```sh\ngh issue view {{id}}\n```";
        expect(renderPrompt(template, item)).toBe(`\`\`\`sh\ngh issue view ${item.id}\n\`\`\``);
      }),
    );
  });
});

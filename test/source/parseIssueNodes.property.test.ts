import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseIssueNodes } from "../../src/source/linear.js";

/**
 * Oracle: the TJ-1529 spec section "Parsing tracker nodes". Nothing here was
 * derived from the implementation.
 *
 * Invariants asserted:
 *  P1 total    - never throws, for any JSON-ish input.
 *  P2 shape    - every returned node has string `id`, `identifier`, `title`.
 *  P3 blank    - a returned node never carries a blank description, and any
 *                description it does carry is already trimmed.
 *  P4 size     - the result is never longer than the input `nodes` array.
 *  P5 order    - the result preserves input order.
 *  P6 pure     - determinism (same input, same output) and no mutation.
 *  P7 rt       - round-trip: a well-formed node with a non-blank description
 *                comes back with `description` equal to the input trimmed.
 */

function payload(nodes: unknown): Record<string, unknown> {
  return { issues: { nodes } } as Record<string, unknown>;
}

/** Arbitrary strings, including whitespace-heavy and multi-line ones. */
const anyString = fc.oneof(
  fc.string(),
  fc.constantFrom("", " ", "   \t ", "\n", "\r\n\r\n", " \t\n ", "TJ-1", "## md\n\n- a\n- b"),
  fc.string().map((s) => `  ${s}\n`),
);

/** Values that are definitely not strings. */
const nonString = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: false }),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.dictionary(fc.string(), fc.integer(), { maxKeys: 3 }),
);

/** Any value at all for an optional field: string or not. */
const anyFieldValue = fc.oneof(anyString, nonString);

/**
 * A node whose required fields are each independently either a string or not,
 * so the generator produces both keepable and skippable nodes.
 */
const arbitraryNode = fc.record(
  {
    id: anyFieldValue,
    identifier: anyFieldValue,
    title: anyFieldValue,
    url: anyFieldValue,
    description: anyFieldValue,
  },
  { requiredKeys: [] },
);

/** Entries that are not objects at all. */
const junkEntry = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.integer(),
  fc.string(),
  fc.boolean(),
  fc.array(fc.integer(), { maxLength: 2 }),
);

const arbitraryEntry = fc.oneof(
  { weight: 3, arbitrary: arbitraryNode as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: junkEntry as fc.Arbitrary<unknown> },
);

/** A node guaranteed to satisfy every required field. */
const wellFormedNode = fc.record(
  {
    id: fc.string({ minLength: 1 }),
    identifier: fc.string({ minLength: 1 }),
    title: fc.string(),
    url: fc.option(fc.webUrl(), { nil: undefined }),
  },
  { requiredKeys: ["id", "identifier", "title"] },
);

/** A string that is non-blank: it has at least one non-whitespace character. */
const nonBlankString = fc.string({ minLength: 1 }).filter((s) => s.trim().length > 0);

/** Padding made only of whitespace. */
const whitespace = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r"), { maxLength: 6 })
  .map((chars) => chars.join(""));

/** A non-blank string with no line breaks, for building multi-line bodies. */
const singleLineNonBlank = fc
  .string({ minLength: 1 })
  .filter((s) => s.trim().length > 0 && !/[\n\r]/.test(s));

describe("P1: parseIssueNodes is total", () => {
  it("never throws for an arbitrary JSON-ish payload", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (data) => {
        expect(() => parseIssueNodes(data as Record<string, unknown>)).not.toThrow();
      }),
      { numRuns: 300 },
    );
  });

  it("never throws for arbitrary values (including undefined and functions)", () => {
    fc.assert(
      fc.property(fc.anything(), (data) => {
        expect(() => parseIssueNodes(data as Record<string, unknown>)).not.toThrow();
      }),
      { numRuns: 300 },
    );
  });

  it("never throws for an arbitrary nodes array, and always returns an array", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        const result = parseIssueNodes(payload(nodes));
        expect(Array.isArray(result)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("never throws when `issues` or `nodes` is an arbitrary value", () => {
    fc.assert(
      fc.property(fc.anything(), fc.boolean(), (value, nested) => {
        const data = (nested ? { issues: { nodes: value } } : { issues: value }) as Record<
          string,
          unknown
        >;
        const result = parseIssueNodes(data);
        expect(Array.isArray(result)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});

describe("P2: every returned node satisfies the required-field contract", () => {
  it("returns only nodes whose id, identifier, and title are strings", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        for (const node of parseIssueNodes(payload(nodes))) {
          expect(typeof node.id).toBe("string");
          expect(typeof node.identifier).toBe("string");
          expect(typeof node.title).toBe("string");
        }
      }),
      { numRuns: 400 },
    );
  });

  it("returns url only as a string, or not at all", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        for (const node of parseIssueNodes(payload(nodes))) {
          if ("url" in node) expect(typeof node.url).toBe("string");
        }
      }),
      { numRuns: 400 },
    );
  });
});

describe("P3: a returned description is never blank and is already trimmed", () => {
  it("omits blank descriptions entirely rather than carrying them", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        for (const node of parseIssueNodes(payload(nodes))) {
          if (!("description" in node)) continue;
          expect(typeof node.description).toBe("string");
          const description = node.description as string;
          expect(description.trim().length).toBeGreaterThan(0);
          // "carried with surrounding whitespace trimmed"
          expect(description).toBe(description.trim());
        }
      }),
      { numRuns: 400 },
    );
  });

  it("never carries a description for a node whose raw description was blank or non-string", () => {
    const blankish = fc.oneof(whitespace, nonString, fc.constant(""));

    fc.assert(
      fc.property(wellFormedNode, blankish, (node, description) => {
        const [parsed] = parseIssueNodes(payload([{ ...node, description }]));
        if (parsed === undefined) throw new Error("expected the well-formed node to parse");
        expect("description" in parsed).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe("P4: the result is never longer than the input", () => {
  it("returns at most one node per input entry", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 15 }), (nodes) => {
        expect(parseIssueNodes(payload(nodes)).length).toBeLessThanOrEqual(nodes.length);
      }),
      { numRuns: 400 },
    );
  });

  it("returns exactly the input length when every entry is well formed", () => {
    fc.assert(
      fc.property(fc.array(wellFormedNode, { maxLength: 10 }), (nodes) => {
        expect(parseIssueNodes(payload(nodes)).length).toBe(nodes.length);
      }),
      { numRuns: 200 },
    );
  });
});

describe("P5: order is preserved relative to the input", () => {
  it("returns the kept nodes as a subsequence of the input, in input order", () => {
    // Each slot is either a well-formed node tagged with a unique id, or junk
    // that carries no string `id` at all, so a returned id always identifies
    // exactly one input slot.
    const slots = fc.array(
      fc.oneof(
        {
          weight: 3,
          arbitrary: fc.record({
            kind: fc.constant("valid" as const),
            title: anyString,
            description: anyFieldValue,
          }),
        },
        {
          weight: 1,
          arbitrary: fc.record({ kind: fc.constant("junk" as const), value: junkEntry }),
        },
      ),
      { maxLength: 15 },
    );

    fc.assert(
      fc.property(slots, (list) => {
        const expectedOrder: string[] = [];
        const nodes = list.map((slot, index) => {
          if (slot.kind === "junk") return (slot as { value: unknown }).value;
          const id = `id-${index}`;
          expectedOrder.push(id);
          const valid = slot as { title: string; description: unknown };
          return {
            id,
            identifier: `TJ-${index}`,
            title: valid.title,
            description: valid.description,
          };
        });

        const returnedIds = parseIssueNodes(payload(nodes)).map((n) => n.id);

        // Every returned id came from a valid slot...
        for (const id of returnedIds) expect(expectedOrder).toContain(id);
        // ...and the returned ids appear in the same relative order.
        const filtered = expectedOrder.filter((id) => returnedIds.includes(id));
        expect(returnedIds).toEqual(filtered);
      }),
      { numRuns: 300 },
    );
  });

  it("preserves order for an all-valid payload", () => {
    fc.assert(
      fc.property(fc.array(fc.string({ minLength: 1 }), { maxLength: 10 }), (titles) => {
        const nodes = titles.map((title, index) => ({
          id: `id-${index}`,
          identifier: `TJ-${index}`,
          title,
        }));

        const result = parseIssueNodes(payload(nodes));

        expect(result.map((n) => n.id)).toEqual(nodes.map((n) => n.id));
        expect(result.map((n) => n.title)).toEqual(titles);
      }),
      { numRuns: 200 },
    );
  });
});

describe("P6: purity", () => {
  it("is deterministic: repeated calls on equal input give equal output", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        const first = parseIssueNodes(payload(nodes));
        const second = parseIssueNodes(payload(nodes));
        const again = parseIssueNodes(payload(nodes));

        expect(second).toEqual(first);
        expect(again).toEqual(first);
      }),
      { numRuns: 300 },
    );
  });

  it("does not mutate the payload it was given", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 12 }), (nodes) => {
        const data = payload(nodes);
        const before = JSON.stringify(data);

        parseIssueNodes(data);

        expect(JSON.stringify(data)).toBe(before);
      }),
      { numRuns: 300 },
    );
  });
});

describe("P7: round-trip for a well-formed node", () => {
  it("returns a well-formed node with its required fields intact", () => {
    fc.assert(
      fc.property(wellFormedNode, (node) => {
        const [parsed] = parseIssueNodes(payload([node]));

        if (parsed === undefined) throw new Error("expected the well-formed node to parse");
        expect(parsed.id).toBe(node.id);
        expect(parsed.identifier).toBe(node.identifier);
        expect(parsed.title).toBe(node.title);
        if (typeof node.url === "string") {
          expect(parsed.url).toBe(node.url);
        } else {
          expect("url" in parsed).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("carries a non-blank description back trimmed at the ends only", () => {
    fc.assert(
      fc.property(
        wellFormedNode,
        whitespace,
        nonBlankString,
        whitespace,
        (node, lead, body, tail) => {
          const raw = `${lead}${body}${tail}`;
          const [parsed] = parseIssueNodes(payload([{ ...node, description: raw }]));

          if (parsed === undefined) throw new Error("expected the well-formed node to parse");
          expect("description" in parsed).toBe(true);
          expect(parsed.description).toBe(raw.trim());
        },
      ),
      { numRuns: 400 },
    );
  });

  it("leaves interior content of a multi-line description untouched", () => {
    fc.assert(
      fc.property(
        wellFormedNode,
        fc.array(singleLineNonBlank, { minLength: 2, maxLength: 6 }),
        (node, lines) => {
          // Blank lines between real lines are interior, so they must survive.
          const body = lines.join("\n\n   \n");
          const [parsed] = parseIssueNodes(payload([{ ...node, description: `\n  ${body}  \n` }]));
          if (parsed === undefined) throw new Error("expected the well-formed node to parse");

          expect(parsed.description).toBe(body.trim());
          // The interior separators are still there, unchanged.
          expect((parsed.description as string).split("\n\n   \n")).toHaveLength(lines.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});

/**
 * Ambiguities in the spec, deliberately left unasserted:
 *  - Whether an empty-string `url` counts as present. The spec only says a node
 *    "without a string url" is kept with url absent; "" is a string, so both
 *    readings are defensible.
 *  - Which characters count as "surrounding whitespace". These properties use
 *    JS `String.prototype.trim` semantics, and the whitespace generators stick
 *    to spaces, tabs, and line breaks, where every reasonable reading agrees.
 *  - Whether duplicate ids within one payload should be de-duplicated. The spec
 *    says nothing, so nothing is asserted about it.
 */

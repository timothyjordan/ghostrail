import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseChildIssues } from "../../src/source/linear.js";

/** Index into a result array, failing loudly rather than yielding `undefined`. */
function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`expected a parsed node at index ${index}`);
  return value;
}

/**
 * Oracle: the "Parsing tracker nodes" section of the TJ-1529 spec.
 *
 * parseChildIssues reads the NESTED `issue.children.nodes` payload. Required
 * fields id/identifier/title must each be a string or the node is skipped
 * whole; url is optional; description is optional and blank counts as absent;
 * trimming applies only at the ends; nothing throws.
 */

/** Values that are not strings, for stressing the required-field type check. */
const nonString = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.array(fc.string(), { maxLength: 2 }),
  fc.record({ nested: fc.string() }),
);

/** Anything that could plausibly land in a `nodes` array off the wire. */
const rawNode = fc.oneof(
  {
    arbitrary: fc.record(
      {
        id: fc.oneof(fc.string(), nonString),
        identifier: fc.oneof(fc.string(), nonString),
        title: fc.oneof(fc.string(), nonString),
        url: fc.oneof(fc.webUrl(), nonString),
        description: fc.oneof(fc.string(), fc.constant("   "), fc.constant(""), nonString),
      },
      { requiredKeys: [] },
    ) as fc.Arbitrary<unknown>,
    weight: 3,
  },
  { arbitrary: fc.anything() as fc.Arbitrary<unknown>, weight: 1 },
);

/** A node guaranteed to satisfy the required-field rule. */
const wellFormedNode = fc.record(
  {
    id: fc.string(),
    identifier: fc.string(),
    title: fc.string(),
    url: fc.oneof(fc.webUrl(), nonString),
    description: fc.oneof(fc.string(), nonString),
  },
  { requiredKeys: ["id", "identifier", "title"] },
);

/** A nested payload whose nodes array is a known length. */
const nestedPayload = (nodes: fc.Arbitrary<unknown>) =>
  fc.array(nodes, { maxLength: 12 }).map((list) => ({ issue: { children: { nodes: list } } }));

/** Arbitrary junk in every position of the nesting, plus the flat wrong shape. */
const arbitraryPayload = fc.oneof(
  nestedPayload(rawNode),
  fc.record({ issue: fc.anything() }, { requiredKeys: [] }),
  fc.record({ issue: fc.record({ children: fc.anything() }, { requiredKeys: [] }) }),
  fc.record({
    issue: fc.record({ children: fc.record({ nodes: fc.anything() }, { requiredKeys: [] }) }),
  }),
  fc.record({ issues: fc.record({ nodes: fc.array(rawNode, { maxLength: 4 }) }) }),
  fc.dictionary(fc.string(), fc.anything(), { maxKeys: 5 }),
);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isWellFormed = (v: unknown): boolean =>
  isRecord(v) &&
  typeof v.id === "string" &&
  typeof v.identifier === "string" &&
  typeof v.title === "string";

describe("parseChildIssues properties", () => {
  it("never throws, for any nested or malformed payload", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        expect(() => parseChildIssues(data as Record<string, unknown>)).not.toThrow();
      }),
      { numRuns: 400 },
    );
  });

  it("always returns an array", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        expect(Array.isArray(parseChildIssues(data as Record<string, unknown>))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("gives every returned node a string id, identifier and title", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        for (const node of parseChildIssues(data as Record<string, unknown>)) {
          expect(typeof node.id).toBe("string");
          expect(typeof node.identifier).toBe("string");
          expect(typeof node.title).toBe("string");
        }
      }),
      { numRuns: 400 },
    );
  });

  it("never returns a node carrying a blank description", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        for (const node of parseChildIssues(data as Record<string, unknown>)) {
          if ("description" in node) {
            expect(typeof node.description).toBe("string");
            expect((node.description as string).trim()).not.toBe("");
            // Trimming is at the ends only, so a carried description is already trimmed.
            expect(node.description).toBe((node.description as string).trim());
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it("never returns a node whose url is present but not a string", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        for (const node of parseChildIssues(data as Record<string, unknown>)) {
          if ("url" in node) expect(typeof node.url).toBe("string");
        }
      }),
      { numRuns: 300 },
    );
  });

  it("never returns more nodes than the input nodes array held", () => {
    fc.assert(
      fc.property(fc.array(rawNode, { maxLength: 12 }), (nodes) => {
        const results = parseChildIssues({ issue: { children: { nodes } } });
        expect(results.length).toBeLessThanOrEqual(nodes.length);
      }),
      { numRuns: 300 },
    );
  });

  it("keeps exactly the well-formed nodes, in input order", () => {
    fc.assert(
      fc.property(fc.array(rawNode, { maxLength: 12 }), (nodes) => {
        const results = parseChildIssues({ issue: { children: { nodes } } });
        const expected = nodes.filter(isWellFormed) as Array<Record<string, unknown>>;
        expect(results.map((n) => [n.id, n.identifier, n.title])).toEqual(
          expected.map((n) => [n.id, n.identifier, n.title]),
        );
      }),
      { numRuns: 400 },
    );
  });

  it("preserves order for well-formed nodes interleaved with junk", () => {
    fc.assert(
      fc.property(
        fc.array(wellFormedNode, { minLength: 1, maxLength: 8 }),
        fc.array(
          fc.oneof(
            fc.constant(null),
            fc.integer(),
            fc.string(),
            fc.array(fc.string(), { maxLength: 2 }),
          ),
          {
            maxLength: 8,
          },
        ),
        (good, junk) => {
          const nodes: unknown[] = [];
          const maxLen = good.length + junk.length;
          let g = 0;
          let j = 0;
          for (let i = 0; i < maxLen; i += 1) {
            if (i % 2 === 0 && g < good.length) nodes.push(good[g++]);
            else if (j < junk.length) nodes.push(junk[j++]);
            else if (g < good.length) nodes.push(good[g++]);
          }
          const results = parseChildIssues({ issue: { children: { nodes } } });
          expect(results.map((n) => n.identifier)).toEqual(good.map((n) => n.identifier));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("is deterministic: repeated calls on the same payload agree exactly", () => {
    fc.assert(
      fc.property(arbitraryPayload, (data) => {
        const first = parseChildIssues(data as Record<string, unknown>);
        const second = parseChildIssues(data as Record<string, unknown>);
        // toStrictEqual so a key present with an undefined value is not treated
        // as equal to that key being absent.
        expect(first).toStrictEqual(second);
      }),
      { numRuns: 300 },
    );
  });

  it("round-trips a well-formed node with a non-blank description", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        fc.string(),
        fc.webUrl(),
        fc.string().filter((s) => s.trim() !== ""),
        fc.stringMatching(/^[ \t\n\r]*$/),
        fc.stringMatching(/^[ \t\n\r]*$/),
        (id, identifier, title, url, body, lead, trail) => {
          const results = parseChildIssues({
            issue: {
              children: {
                nodes: [{ id, identifier, title, url, description: `${lead}${body}${trail}` }],
              },
            },
          });
          expect(results).toHaveLength(1);
          expect(results[0]?.id).toBe(id);
          expect(results[0]?.identifier).toBe(identifier);
          expect(results[0]?.title).toBe(title);
          expect(results[0]?.url).toBe(url);
          expect(results[0]?.description).toBe(body.trim());
          // Interior content survives: the trimmed body is a substring of the input.
          expect(`${lead}${body}${trail}`).toContain(body.trim());
        },
      ),
      { numRuns: 300 },
    );
  });

  it("round-trips a well-formed node with no description and no url", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (id, identifier, title) => {
        const results = parseChildIssues({
          issue: { children: { nodes: [{ id, identifier, title }] } },
        });
        expect(results).toHaveLength(1);
        expect("description" in at(results, 0)).toBe(false);
        expect("url" in at(results, 0)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("yields nothing when the nesting is broken at any level", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("issue", "children", "nodes"),
        // None of these is a container, so no level can accidentally still parse.
        fc.oneof(
          fc.constant(null),
          fc.constant(undefined),
          fc.integer(),
          fc.string(),
          fc.boolean(),
        ),
        (level, broken) => {
          let data: Record<string, unknown>;
          if (level === "nodes") data = { issue: { children: { nodes: broken } } };
          else if (level === "children") data = { issue: { children: broken } };
          else data = { issue: broken };
          expect(parseChildIssues(data)).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("yields nothing for the flat issues.nodes shape, however well-formed", () => {
    fc.assert(
      fc.property(fc.array(wellFormedNode, { minLength: 1, maxLength: 6 }), (nodes) => {
        expect(parseChildIssues({ issues: { nodes } })).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it("does not mutate the payload it was handed", () => {
    fc.assert(
      fc.property(nestedPayload(wellFormedNode), (data) => {
        const before = JSON.stringify(data);
        parseChildIssues(data as Record<string, unknown>);
        expect(JSON.stringify(data)).toBe(before);
      }),
      { numRuns: 200 },
    );
  });
});

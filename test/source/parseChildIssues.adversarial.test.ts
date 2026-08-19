import { describe, expect, it } from "vitest";
import { parseChildIssues } from "../../src/source/linear.js";

/** Index into a result array, failing loudly rather than yielding `undefined`. */
function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`expected a parsed node at index ${index}`);
  return value;
}

/**
 * Oracle: the "Parsing tracker nodes" section of the TJ-1529 spec, plus the
 * facade comment `Extract child issues from an "issue.children" payload,
 * skipping malformed nodes.`
 *
 * The payload this unit reads is NESTED: `issue.children.nodes`. That is one
 * level deeper than the sibling unit `parseIssueNodes`, which reads the flat
 * `issues.nodes`. Most of the adversarial pressure below is on that nesting.
 */

const validNode = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "9d1f7c4e-0000-4000-8000-000000000001",
  identifier: "TJ-1",
  title: "A child issue",
  ...over,
});

const payload = (nodes: unknown): Record<string, unknown> => ({
  issue: { children: { nodes } },
});

describe("parseChildIssues: the issue.children.nodes nesting", () => {
  it("returns an empty array for an empty payload object", () => {
    expect(parseChildIssues({})).toEqual([]);
  });

  it.each([
    ["issue missing", {} as Record<string, unknown>],
    ["issue null", { issue: null }],
    ["issue undefined", { issue: undefined }],
    ["issue a string", { issue: "TJ-1" }],
    ["issue a number", { issue: 42 }],
    ["issue a boolean", { issue: true }],
    ["issue an array", { issue: [] }],
    ["issue an array of node-shaped objects", { issue: [validNode()] }],
  ])("returns an empty array without throwing when %s", (_label, data) => {
    expect(() => parseChildIssues(data as Record<string, unknown>)).not.toThrow();
    expect(parseChildIssues(data as Record<string, unknown>)).toEqual([]);
  });

  it.each([
    ["children missing", { issue: {} }],
    ["children null", { issue: { children: null } }],
    ["children undefined", { issue: { children: undefined } }],
    ["children a string", { issue: { children: "nodes" } }],
    ["children a number", { issue: { children: 0 } }],
    ["children an array of nodes", { issue: { children: [validNode()] } }],
  ])("returns an empty array without throwing when %s", (_label, data) => {
    expect(() => parseChildIssues(data as Record<string, unknown>)).not.toThrow();
    expect(parseChildIssues(data as Record<string, unknown>)).toEqual([]);
  });

  it.each([
    ["nodes missing", { issue: { children: {} } }],
    ["nodes null", payload(null)],
    ["nodes undefined", payload(undefined)],
    ["nodes a string", payload("nodes")],
    ["nodes a number", payload(3)],
    ["nodes a boolean", payload(false)],
    ["nodes an object keyed like an array", payload({ 0: validNode(), length: 1 })],
    ["nodes a single bare node object", payload(validNode())],
  ])("returns an empty array without throwing when %s", (_label, data) => {
    expect(() => parseChildIssues(data as Record<string, unknown>)).not.toThrow();
    expect(parseChildIssues(data as Record<string, unknown>)).toEqual([]);
  });

  it("returns an empty array for an empty nodes array", () => {
    expect(parseChildIssues(payload([]))).toEqual([]);
  });

  it("reads a well-formed nested payload", () => {
    expect(parseChildIssues(payload([validNode()]))).toEqual([
      {
        id: "9d1f7c4e-0000-4000-8000-000000000001",
        identifier: "TJ-1",
        title: "A child issue",
      },
    ]);
  });
});

describe("parseChildIssues: the flat issues.nodes shape is the wrong shape", () => {
  // This unit is documented as reading `issue.children.nodes`. The flat
  // `issues.nodes` payload belongs to parseIssueNodes, so it carries no child
  // issues for this unit and must yield nothing.
  it("returns an empty array for a flat issues.nodes payload", () => {
    expect(
      parseChildIssues({ issues: { nodes: [validNode(), validNode({ identifier: "TJ-2" })] } }),
    ).toEqual([]);
  });

  it("returns an empty array for a bare nodes payload", () => {
    expect(parseChildIssues({ nodes: [validNode()] })).toEqual([]);
  });

  it("returns an empty array for a children.nodes payload missing the issue wrapper", () => {
    expect(parseChildIssues({ children: { nodes: [validNode()] } })).toEqual([]);
  });

  it("ignores a sibling flat payload when the nested one is present", () => {
    const data = {
      issues: { nodes: [validNode({ id: "flat", identifier: "TJ-99", title: "flat" })] },
      issue: {
        children: { nodes: [validNode({ id: "nested", identifier: "TJ-2", title: "nested" })] },
      },
    };
    expect(parseChildIssues(data)).toEqual([{ id: "nested", identifier: "TJ-2", title: "nested" }]);
  });
});

describe("parseChildIssues: required fields id, identifier, title", () => {
  const notAString: Array<[string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["a number", 7],
    ["a boolean", true],
    ["an object", { toString: "nope" }],
    ["an array", ["TJ-1"]],
  ];

  for (const field of ["id", "identifier", "title"] as const) {
    it.each(notAString)(`skips the node entirely when ${field} is %s`, (_label, value) => {
      const data = payload([validNode({ [field]: value })]);
      expect(parseChildIssues(data)).toEqual([]);
    });

    it(`skips the node entirely when ${field} is absent`, () => {
      const node = validNode();
      delete node[field];
      expect(parseChildIssues(payload([node]))).toEqual([]);
    });
  }

  it("skips the node rather than partly keeping it", () => {
    const results = parseChildIssues(
      payload([validNode({ title: 123, url: "https://linear.app/x", description: "body" })]),
    );
    expect(results).toHaveLength(0);
  });

  // The spec makes "blank counts as absent" a rule for `description` only. For
  // the three required fields the rule is stated as a type check ("must each be
  // a string"), so an empty string satisfies it.
  it("keeps a node whose required fields are empty strings", () => {
    expect(parseChildIssues(payload([{ id: "", identifier: "", title: "" }]))).toEqual([
      { id: "", identifier: "", title: "" },
    ]);
  });

  it("keeps a node whose title is only whitespace", () => {
    expect(parseChildIssues(payload([validNode({ title: "   " })]))).toEqual([
      { id: "9d1f7c4e-0000-4000-8000-000000000001", identifier: "TJ-1", title: "   " },
    ]);
  });
});

describe("parseChildIssues: malformed entries inside the nodes array", () => {
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a number", 12],
    ["a string", "TJ-1"],
    ["a boolean", false],
    ["an array", []],
    ["an empty object", {}],
  ])("skips a node that is %s", (_label, entry) => {
    expect(() => parseChildIssues(payload([entry]))).not.toThrow();
    expect(parseChildIssues(payload([entry]))).toEqual([]);
  });

  it("keeps the valid nodes, in order, alongside junk entries", () => {
    const data = payload([
      null,
      validNode({ id: "a", identifier: "TJ-1", title: "first" }),
      42,
      "TJ-oops",
      validNode({ id: "b", identifier: "TJ-2", title: "second" }),
      [],
      { id: "c", identifier: "TJ-3" },
      undefined,
      validNode({ id: "d", identifier: "TJ-4", title: "third" }),
    ]);
    expect(parseChildIssues(data)).toEqual([
      { id: "a", identifier: "TJ-1", title: "first" },
      { id: "b", identifier: "TJ-2", title: "second" },
      { id: "d", identifier: "TJ-4", title: "third" },
    ]);
  });

  it("preserves the payload order rather than sorting by identifier", () => {
    const data = payload([
      validNode({ id: "z", identifier: "TJ-9", title: "z" }),
      validNode({ id: "m", identifier: "TJ-5", title: "m" }),
      validNode({ id: "a", identifier: "TJ-1", title: "a" }),
    ]);
    expect(parseChildIssues(data).map((n) => n.identifier)).toEqual(["TJ-9", "TJ-5", "TJ-1"]);
  });

  it("does not throw on a sparse nodes array", () => {
    const sparse = new Array(3);
    sparse[1] = validNode();
    expect(() => parseChildIssues(payload(sparse))).not.toThrow();
    expect(parseChildIssues(payload(sparse))).toEqual([
      { id: "9d1f7c4e-0000-4000-8000-000000000001", identifier: "TJ-1", title: "A child issue" },
    ]);
  });
});

describe("parseChildIssues: url is optional", () => {
  it("carries a string url", () => {
    const [node] = parseChildIssues(
      payload([validNode({ url: "https://linear.app/tj/issue/TJ-1" })]),
    );
    if (node === undefined) throw new Error("expected one parsed node");
    expect(node.url).toBe("https://linear.app/tj/issue/TJ-1");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 1],
    ["a boolean", true],
    ["an object", { href: "https://linear.app" }],
    ["an array", ["https://linear.app"]],
  ])("keeps the node but leaves url absent when url is %s", (_label, value) => {
    const results = parseChildIssues(payload([validNode({ url: value })]));
    expect(results).toHaveLength(1);
    expect("url" in at(results, 0)).toBe(false);
  });

  it("leaves url absent when the key is missing", () => {
    const results = parseChildIssues(payload([validNode()]));
    expect(results).toHaveLength(1);
    expect("url" in at(results, 0)).toBe(false);
  });

  // The spec constrains url only by type ("A node without a string url"), so an
  // empty-string url is a string and is carried as-is.
  it("carries an empty-string url as a present, empty url", () => {
    const results = parseChildIssues(payload([validNode({ url: "" })]));
    expect("url" in at(results, 0)).toBe(true);
    expect(results[0]?.url).toBe("");
  });
});

describe("parseChildIssues: description is optional and blank counts as absent", () => {
  it.each([
    ["missing", undefined],
    ["null", null],
    ["an empty string", ""],
    ["a single space", " "],
    ["only spaces", "     "],
    ["only tabs and newlines", "\t\n \r\n\t"],
    ["only newlines", "\n\n\n"],
    ["a number", 0],
    ["a number that is truthy", 99],
    ["a boolean", false],
    ["an object", { body: "text" }],
    ["an array", ["text"]],
  ])("omits description entirely when it is %s", (_label, value) => {
    const results = parseChildIssues(payload([validNode({ description: value })]));
    expect(results).toHaveLength(1);
    expect("description" in at(results, 0)).toBe(false);
  });

  it("omits description when the key is absent", () => {
    const results = parseChildIssues(payload([validNode()]));
    expect("description" in at(results, 0)).toBe(false);
  });

  it("never carries a blank description as an empty string", () => {
    const results = parseChildIssues(payload([validNode({ description: "   " })]));
    expect(results[0]).not.toHaveProperty("description");
    expect(JSON.stringify(results[0])).not.toContain("description");
  });

  it("carries a real description trimmed at the ends", () => {
    const results = parseChildIssues(
      payload([validNode({ description: "   Milestone issue.   " })]),
    );
    expect(results[0]?.description).toBe("Milestone issue.");
  });

  it("trims leading and trailing newlines only", () => {
    const results = parseChildIssues(
      payload([validNode({ description: "\n\nMilestone issue.\n\n" })]),
    );
    expect(results[0]?.description).toBe("Milestone issue.");
  });

  it("preserves interior newlines and blank lines", () => {
    const body = "Line one\n\nLine two\nLine three";
    const results = parseChildIssues(payload([validNode({ description: `\n  ${body}  \n` })]));
    expect(results[0]?.description).toBe(body);
    expect(results[0]?.description).toContain("Line one\n\nLine two\nLine three");
  });

  it("preserves interior markdown verbatim", () => {
    const body = [
      "## Goal",
      "",
      "Break this into sub-issues.",
      "",
      "```ts",
      "const x = { a: 1 };",
      "```",
      "",
      "- [ ] one",
      "- [x] two",
    ].join("\n");
    const results = parseChildIssues(payload([validNode({ description: `\t${body}\n  ` })]));
    expect(results[0]?.description).toBe(body);
  });

  it("preserves interior indentation while trimming the ends", () => {
    const results = parseChildIssues(
      payload([validNode({ description: "  a\n    indented\n  b  " })]),
    );
    expect(results[0]?.description).toBe("a\n    indented\n  b");
  });

  it("keeps a description that is only punctuation", () => {
    const results = parseChildIssues(payload([validNode({ description: " - " })]));
    expect(results[0]?.description).toBe("-");
  });

  it("carries the observed TJ-683 style body through intact", () => {
    const body = "Milestone issue, will be broken into sub-issues when started";
    const results = parseChildIssues(payload([validNode({ description: ` ${body} ` })]));
    expect(results[0]?.description).toBe(body);
  });
});

describe("parseChildIssues: whole-node shape", () => {
  it("returns exactly the documented fields for a fully populated node", () => {
    const results = parseChildIssues(
      payload([
        {
          id: "uuid-1",
          identifier: "TJ-2",
          title: "Child",
          url: "https://linear.app/tj/issue/TJ-2",
          description: "  body  ",
          // Extra tracker fields must not confuse the parse.
          state: { name: "Todo" },
          assignee: null,
        },
      ]),
    );
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe("uuid-1");
    expect(results[0]?.identifier).toBe("TJ-2");
    expect(results[0]?.title).toBe("Child");
    expect(results[0]?.url).toBe("https://linear.app/tj/issue/TJ-2");
    expect(results[0]?.description).toBe("body");
    // Whether unknown tracker fields are dropped from the result is not stated
    // in the spec, so nothing is asserted about `state` or `assignee` here.
  });

  it("is deterministic across repeated calls on the same payload", () => {
    const data = payload([
      validNode({ description: " body " }),
      "junk",
      validNode({ identifier: "TJ-2", url: "u" }),
    ]);
    expect(parseChildIssues(data)).toStrictEqual(parseChildIssues(data));
  });

  // The spec states purity ("no I/O; the item argument is never mutated") for
  // renderPrompt. Read as the same house rule for the parsers, which are
  // described only as mapping raw nodes to internal nodes.
  it("does not mutate the payload it was handed", () => {
    const data = payload([validNode({ description: "  body  ", url: "https://linear.app" })]);
    const before = JSON.stringify(data);
    parseChildIssues(data);
    expect(JSON.stringify(data)).toBe(before);
  });
});

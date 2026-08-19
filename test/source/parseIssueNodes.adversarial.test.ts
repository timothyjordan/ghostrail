import { describe, expect, it } from "vitest";
import { parseIssueNodes } from "../../src/source/linear.js";

/**
 * Oracle: the TJ-1529 spec section "Parsing tracker nodes" plus the declared
 * `IssueNode` shape. Nothing here was derived from the implementation.
 *
 * Spec claims under test:
 *  - `id`, `identifier`, `title` must each be a string; a node missing any of
 *    them, or holding a non-string in any of them, is skipped ENTIRELY rather
 *    than partly kept.
 *  - A payload that is missing, not an array, or holds non-object entries
 *    yields the entries it can parse and skips the rest, never throwing.
 *  - `url` is optional: a node without a string `url` is still kept, with `url`
 *    absent from the result.
 *  - `description` is optional and blank counts as absent: missing, non-string,
 *    empty, or whitespace-only is omitted from the result entirely.
 *  - A string description is carried trimmed at the ends only; interior
 *    newlines, blank lines, and markdown survive intact.
 *
 * Ambiguities noted inline where the spec does not decide the question; those
 * cases are deliberately not asserted.
 */

/** Build an `issues.nodes` payload around whatever `nodes` value is given. */
function payload(nodes: unknown): Record<string, unknown> {
  return { issues: { nodes } } as Record<string, unknown>;
}

/** A node that satisfies every required field, for use as a control. */
function validNode(suffix: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `uuid-${suffix}`,
    identifier: `TJ-${suffix}`,
    title: `Title ${suffix}`,
    ...extra,
  };
}

/** Values that are not strings, one per JSON-ish kind the spec calls out. */
const NON_STRINGS: ReadonlyArray<readonly [string, unknown]> = [
  ["number", 42],
  ["null", null],
  ["object", { toString: "nope" }],
  ["array", ["TJ-1"]],
  ["boolean", true],
];

const REQUIRED_FIELDS = ["id", "identifier", "title"] as const;

describe("parseIssueNodes: required fields", () => {
  it("keeps a node that has all three required fields as strings", () => {
    const result = parseIssueNodes(payload([validNode("1")]));

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("uuid-1");
    expect(result[0]?.identifier).toBe("TJ-1");
    expect(result[0]?.title).toBe("Title 1");
  });

  for (const field of REQUIRED_FIELDS) {
    it(`skips a node missing \`${field}\` entirely, keeping neighbours`, () => {
      const broken = validNode("broken");
      delete broken[field];

      const result = parseIssueNodes(payload([validNode("before"), broken, validNode("after")]));

      expect(result).toHaveLength(2);
      expect(result.map((n) => n.identifier)).toEqual(["TJ-before", "TJ-after"]);
      // "skipped entirely rather than partly kept": no shard of the bad node survives.
      expect(result.some((n) => n.identifier === "TJ-broken")).toBe(false);
      expect(result.some((n) => n.id === "uuid-broken")).toBe(false);
      expect(result.some((n) => n.title === "Title broken")).toBe(false);
    });

    for (const [kind, value] of NON_STRINGS) {
      it(`skips a node whose \`${field}\` is a ${kind}`, () => {
        const broken = validNode("broken", { [field]: value });

        const result = parseIssueNodes(payload([broken, validNode("ok")]));

        expect(result).toHaveLength(1);
        expect(result[0]?.identifier).toBe("TJ-ok");
      });
    }
  }

  it("never partly keeps a bad node even when its optional fields are perfect", () => {
    // The optional fields are exactly the tempting ones to salvage.
    const broken = {
      identifier: "TJ-partial",
      title: "Has url and description but no id",
      url: "https://linear.app/x/issue/TJ-partial",
      description: "A real body that must not reach the caller.",
    };

    const result = parseIssueNodes(payload([broken]));

    expect(result).toEqual([]);
  });

  it("skips a node that fails several required fields at once", () => {
    const result = parseIssueNodes(
      payload([{ id: 7, identifier: null, title: [] }, validNode("ok")]),
    );

    expect(result.map((n) => n.identifier)).toEqual(["TJ-ok"]);
  });
});

describe("parseIssueNodes: malformed payloads never throw", () => {
  const BAD_PAYLOADS: ReadonlyArray<readonly [string, unknown]> = [
    ["an empty object", {}],
    ["`issues` missing", { data: { nodes: [] } }],
    ["`issues` null", { issues: null }],
    ["`issues` undefined", { issues: undefined }],
    ["`issues` a string", { issues: "issues" }],
    ["`issues` a number", { issues: 0 }],
    ["`issues` a boolean", { issues: false }],
    ["`issues` an array", { issues: [validNode("1")] }],
    ["`nodes` missing", { issues: { pageInfo: {} } }],
    ["`nodes` null", { issues: { nodes: null } }],
    ["`nodes` undefined", { issues: { nodes: undefined } }],
    ["`nodes` an object", { issues: { nodes: { 0: validNode("1") } } }],
    ["`nodes` a string", { issues: { nodes: "nodes" } }],
    ["`nodes` a number", { issues: { nodes: 3 } }],
    ["`nodes` a boolean", { issues: { nodes: true } }],
    // The declared parameter type is `Record<string, unknown>`, but the spec
    // says the parser never throws on a malformed payload, so callers handing
    // over a bad `data` (a failed request, a null `data` field) get [].
    ["a null payload", null],
    ["an undefined payload", undefined],
    ["a string payload", "nope"],
    ["a number payload", 12],
    ["an array payload", []],
  ];

  for (const [label, data] of BAD_PAYLOADS) {
    it(`returns an empty array for ${label} without throwing`, () => {
      let result: ReturnType<typeof parseIssueNodes> | undefined;

      expect(() => {
        result = parseIssueNodes(data as Record<string, unknown>);
      }).not.toThrow();
      expect(result).toEqual([]);
    });
  }

  it("returns an empty array for an empty nodes array", () => {
    expect(parseIssueNodes(payload([]))).toEqual([]);
  });
});

describe("parseIssueNodes: non-object entries inside nodes", () => {
  it("keeps the valid nodes and skips every non-object entry, preserving order", () => {
    const nodes = [
      null,
      validNode("1"),
      undefined,
      7,
      "TJ-2",
      validNode("2"),
      [validNode("3")],
      true,
      validNode("3"),
    ];

    const result = parseIssueNodes(payload(nodes));

    expect(result.map((n) => n.identifier)).toEqual(["TJ-1", "TJ-2", "TJ-3"]);
  });

  it("does not throw when every entry is junk", () => {
    const result = parseIssueNodes(payload([null, undefined, 0, "", [], true, Number.NaN]));

    expect(result).toEqual([]);
  });

  it("keeps the trailing valid node when the array starts with junk", () => {
    const result = parseIssueNodes(payload([null, null, validNode("last")]));

    expect(result.map((n) => n.identifier)).toEqual(["TJ-last"]);
  });
});

describe("parseIssueNodes: url is optional", () => {
  it("keeps a node with no url at all and leaves `url` absent from the result", () => {
    const [node] = parseIssueNodes(payload([validNode("1")]));
    if (node === undefined) throw new Error("expected one parsed node");

    expect(node.identifier).toBe("TJ-1");
    expect("url" in node).toBe(false);
  });

  it("carries a string url through unchanged", () => {
    const [node] = parseIssueNodes(
      payload([validNode("1", { url: "https://linear.app/team/issue/TJ-1" })]),
    );
    if (node === undefined) throw new Error("expected one parsed node");

    expect("url" in node).toBe(true);
    expect(node.url).toBe("https://linear.app/team/issue/TJ-1");
  });

  for (const [kind, value] of NON_STRINGS) {
    it(`keeps a node whose url is a ${kind}, with \`url\` absent`, () => {
      const [node] = parseIssueNodes(payload([validNode("1", { url: value })]));
      if (node === undefined) throw new Error("expected one parsed node");

      expect(node).toBeDefined();
      expect(node.identifier).toBe("TJ-1");
      expect("url" in node).toBe(false);
    });
  }

  it("keeps a node whose url is explicitly undefined, with `url` absent", () => {
    const [node] = parseIssueNodes(payload([validNode("1", { url: undefined })]));
    if (node === undefined) throw new Error("expected one parsed node");

    expect(node.identifier).toBe("TJ-1");
    expect("url" in node).toBe(false);
  });

  // Ambiguity: the spec says "without a string url", so an empty-string url is
  // still a string. Whether "" should be treated as absent (the way a blank
  // description is) is not stated, so it is deliberately not asserted here.
});

describe("parseIssueNodes: description is optional and blank counts as absent", () => {
  const BLANKS: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", Symbol("absent")],
    ["explicitly undefined", undefined],
    ["an empty string", ""],
    ["a single space", " "],
    ["spaces and tabs", "   \t  "],
    ["newlines only", "\n\n"],
    ["mixed whitespace", " \t\r\n \n "],
    ...NON_STRINGS.map(([kind, value]) => [`a ${kind}`, value] as const),
  ];

  for (const [label, value] of BLANKS) {
    it(`omits \`description\` from the result when it is ${label}`, () => {
      const extra = typeof value === "symbol" ? {} : { description: value };
      const [node] = parseIssueNodes(payload([validNode("1", extra)]));
      if (node === undefined) throw new Error("expected one parsed node");

      expect(node).toBeDefined();
      expect(node.identifier).toBe("TJ-1");
      // Presence, not value: a consumer testing `'description' in node` must
      // get a truthful answer so renderPrompt falls through to NO_DESCRIPTION.
      expect("description" in node).toBe(false);
    });
  }

  it("exposes only the fields it actually has for a bare valid node", () => {
    const [node] = parseIssueNodes(payload([validNode("1")]));
    if (node === undefined) throw new Error("expected one parsed node");

    expect(Object.keys(node).sort()).toEqual(["id", "identifier", "title"]);
  });

  it("carries a real description, trimmed at the ends", () => {
    const [node] = parseIssueNodes(
      payload([validNode("1", { description: "   Milestone issue, do not build.  \n" })]),
    );
    if (node === undefined) throw new Error("expected one parsed node");

    expect("description" in node).toBe(true);
    expect(node.description).toBe("Milestone issue, do not build.");
  });

  it("preserves interior newlines, blank lines, and markdown exactly", () => {
    const body = [
      "## Goal",
      "",
      "Ship the thing.",
      "",
      "- [ ] step one",
      "- [ ] step two",
      "",
      "```ts",
      "const x = 1;",
      "",
      "const y = 2;",
      "```",
      "",
      "Trailing note   with   inner   spaces.",
    ].join("\n");

    const [node] = parseIssueNodes(
      payload([validNode("1", { description: `\n\n  ${body}  \n\t\n` })]),
    );
    if (node === undefined) throw new Error("expected one parsed node");

    // Only the ends are trimmed; the leading two spaces of the first line go
    // with the surrounding whitespace, everything after the first non-space
    // character is untouched.
    expect(node.description).toBe(body);
    expect(node.description).toContain("\n\n- [ ] step one");
    expect(node.description).toContain("```ts\nconst x = 1;\n\nconst y = 2;\n```");
    expect(node.description).toContain("Trailing note   with   inner   spaces.");
  });

  it("keeps a description that is blank only in the middle", () => {
    const [node] = parseIssueNodes(payload([validNode("1", { description: "a\n\n   \n\nb" })]));
    if (node === undefined) throw new Error("expected one parsed node");

    expect(node.description).toBe("a\n\n   \n\nb");
  });

  it("keeps a one-character description", () => {
    const [node] = parseIssueNodes(payload([validNode("1", { description: " x " })]));
    if (node === undefined) throw new Error("expected one parsed node");

    expect(node.description).toBe("x");
  });
});

describe("parseIssueNodes: mixed realistic payload", () => {
  it("maps a payload of good, blank-bodied, urlless, and broken nodes correctly", () => {
    const result = parseIssueNodes(
      payload([
        validNode("683", {
          url: "https://linear.app/t/issue/TJ-683",
          description: "  Milestone issue, will be broken into sub-issues when started.\n",
        }),
        { id: "uuid-x", identifier: "TJ-x", title: 42, description: "skipped" },
        validNode("684", { description: "   " }),
        null,
        validNode("685", { url: 99 }),
      ]),
    );

    expect(result).toHaveLength(3);
    expect(result.map((n) => n.identifier)).toEqual(["TJ-683", "TJ-684", "TJ-685"]);

    const [first, second, third] = result;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("expected three parsed nodes");
    }

    expect(first.description).toBe("Milestone issue, will be broken into sub-issues when started.");
    expect(first.url).toBe("https://linear.app/t/issue/TJ-683");

    expect("description" in second).toBe(false);
    expect("url" in second).toBe(false);

    expect("url" in third).toBe(false);
  });

  it("does not mutate the payload it was handed", () => {
    const node = validNode("1", { description: "  body  ", url: 5 });
    const data = payload([node]);
    const snapshot = JSON.parse(JSON.stringify(data));

    parseIssueNodes(data);

    expect(JSON.parse(JSON.stringify(data))).toEqual(snapshot);
  });
});

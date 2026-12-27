import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import type { WorkItem } from "../../src/loop/ports.js";
import { LinearSource, parseChildIssues } from "../../src/source/linear.js";
import type { LinearRequester } from "../../src/source/linear.js";

/**
 * Oracle derived from the spec of the two resumable-triage additions to the
 * Linear source (`parseChildIssues` and `LinearSource.listSubIssues`), not from
 * the adapter's implementation. A FAKE requester dispatches on the GraphQL
 * operation-name substring in the query text and returns canned payloads,
 * recording each call so we can assert on the operations issued and the
 * variables passed.
 */

interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
}

interface ChildNode {
  id: string;
  identifier: string;
  title: string;
  url?: string;
}

const OP_NAMES = [
  "Bootstrap",
  "EligibleIssues",
  "IssueChildren",
  "IssueRelationCreate",
  "IssueCreate",
  "IssueUpdate",
] as const;

function opNameOf(query: string): string {
  for (const name of OP_NAMES) {
    if (query.includes(name)) return name;
  }
  return "Unknown";
}

interface FakeOptions {
  /** Nodes returned by IssueChildren as `issue.children.nodes`. */
  childNodes?: unknown[];
}

function makeFakeRequester(opts: FakeOptions = {}): {
  requester: LinearRequester;
  calls: RecordedCall[];
  ops: () => string[];
  callFor: (op: string) => RecordedCall | undefined;
  callsFor: (op: string) => RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const childNodes = opts.childNodes ?? [];

  const requester: LinearRequester = async (query, variables) => {
    calls.push({ query, variables });
    switch (opNameOf(query)) {
      case "Bootstrap":
        return {
          viewer: { id: "bot-1" },
          teams: { nodes: [{ id: "team-1" }] },
          workflowStates: { nodes: [] },
        };
      case "EligibleIssues":
        return { issues: { nodes: [] } };
      case "IssueChildren":
        return { issue: { children: { nodes: childNodes } } };
      default:
        throw new Error(`unexpected operation in query: ${query}`);
    }
  };

  return {
    requester,
    calls,
    ops: () => calls.map((c) => opNameOf(c.query)),
    callFor: (op) => calls.find((c) => opNameOf(c.query) === op),
    callsFor: (op) => calls.filter((c) => opNameOf(c.query) === op),
  };
}

const baseEligible: EligibleFilter = { labels: [] };

function newSource(requester: LinearRequester): LinearSource {
  return new LinearSource(requester, { team: "TJ", eligible: baseEligible });
}

describe("parseChildIssues", () => {
  it("maps well-formed child nodes in payload order", () => {
    const data = {
      issue: {
        children: {
          nodes: [
            { id: "uuid-a", identifier: "TJ-2", title: "First", url: "https://x/TJ-2" },
            { id: "uuid-b", identifier: "TJ-3", title: "Second", url: "https://x/TJ-3" },
            { id: "uuid-c", identifier: "TJ-4", title: "Third", url: "https://x/TJ-4" },
          ],
        },
      },
    };

    expect(parseChildIssues(data)).toEqual([
      { id: "uuid-a", identifier: "TJ-2", title: "First", url: "https://x/TJ-2" },
      { id: "uuid-b", identifier: "TJ-3", title: "Second", url: "https://x/TJ-3" },
      { id: "uuid-c", identifier: "TJ-4", title: "Third", url: "https://x/TJ-4" },
    ]);
  });

  it("keeps a node that has no url, with url undefined", () => {
    const data = {
      issue: {
        children: {
          nodes: [
            { id: "uuid-a", identifier: "TJ-2", title: "No link" },
            { id: "uuid-b", identifier: "TJ-3", title: "Bad link", url: 42 },
          ],
        },
      },
    };

    const parsed = parseChildIssues(data);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.id).toBe("uuid-a");
    expect(parsed[0]?.identifier).toBe("TJ-2");
    expect(parsed[0]?.title).toBe("No link");
    expect(parsed[0]?.url).toBeUndefined();
    expect(parsed[1]?.identifier).toBe("TJ-3");
    expect(parsed[1]?.url).toBeUndefined();
  });

  it("drops nodes missing an identifying field", () => {
    const data = {
      issue: {
        children: {
          nodes: [
            { id: "uuid-a", identifier: "TJ-2" }, // no title
            { id: "uuid-b", title: "No identifier", url: "https://x/b" },
            { identifier: "TJ-4", title: "No id", url: "https://x/c" },
            { id: "uuid-d", identifier: "TJ-5", title: 7 }, // non-string title
            { id: "uuid-e", identifier: "TJ-6", title: "Kept", url: "https://x/TJ-6" },
          ],
        },
      },
    };

    expect(parseChildIssues(data)).toEqual([
      { id: "uuid-e", identifier: "TJ-6", title: "Kept", url: "https://x/TJ-6" },
    ]);
  });

  it("skips non-object nodes", () => {
    const data = {
      issue: {
        children: {
          nodes: [
            null,
            "TJ-2",
            17,
            { id: "uuid-a", identifier: "TJ-3", title: "Real", url: "https://x/TJ-3" },
          ],
        },
      },
    };

    expect(parseChildIssues(data)).toEqual([
      { id: "uuid-a", identifier: "TJ-3", title: "Real", url: "https://x/TJ-3" },
    ]);
  });

  it("returns [] when nodes is missing or not an array", () => {
    expect(parseChildIssues({})).toEqual([]);
    expect(parseChildIssues({ issue: null })).toEqual([]);
    expect(parseChildIssues({ issue: {} })).toEqual([]);
    expect(parseChildIssues({ issue: { children: {} } })).toEqual([]);
    expect(parseChildIssues({ issue: { children: { nodes: null } } })).toEqual([]);
    expect(parseChildIssues({ issue: { children: { nodes: "nope" } } })).toEqual([]);
    expect(parseChildIssues({ issue: { children: { nodes: { "0": {} } } } })).toEqual([]);
  });
});

describe("LinearSource.listSubIssues", () => {
  it("issues the IssueChildren op with the parent identifier and no prior listEligible", async () => {
    const childNodes: ChildNode[] = [
      { id: "uuid-a", identifier: "TJ-2", title: "Child one", url: "https://x/TJ-2" },
      { id: "uuid-b", identifier: "TJ-3", title: "Child two" },
    ];
    const fake = makeFakeRequester({ childNodes });
    const source = newSource(fake.requester);

    const parent: WorkItem = { id: "TJ-1", title: "Parent" };
    const result = await source.listSubIssues(parent);

    const call = fake.callFor("IssueChildren");
    expect(call).toBeDefined();
    expect(call?.query).toContain("IssueChildren");
    expect(call?.variables.id).toBe("TJ-1");

    // No EligibleIssues call was needed to resolve the parent.
    expect(fake.callsFor("EligibleIssues")).toHaveLength(0);

    expect(result).toHaveLength(2);
    expect(result.map((i) => i.id)).toEqual(["TJ-2", "TJ-3"]);
    expect(result.map((i) => i.title)).toEqual(["Child one", "Child two"]);
    expect(result[0]?.url).toBe("https://x/TJ-2");
    expect(result[1]?.url).toBeUndefined();
  });

  it("returns [] when the parent has no children", async () => {
    const fake = makeFakeRequester({ childNodes: [] });
    const source = newSource(fake.requester);

    const result = await source.listSubIssues({ id: "TJ-1", title: "Parent" });

    expect(result).toEqual([]);
    expect(fake.callFor("IssueChildren")?.variables.id).toBe("TJ-1");
  });

  it("paginates through all IssueChildren pages when pageInfo.hasNextPage is true", async () => {
    const calls: RecordedCall[] = [];
    const requester: LinearRequester = async (query, variables) => {
      calls.push({ query, variables });
      if (variables.after === undefined) {
        return {
          issue: {
            children: {
              nodes: [
                {
                  id: "uuid-1",
                  identifier: "TJ-101",
                  title: "Old cycle",
                  description: "<!-- ghostrail:cycle key=initial -->",
                },
              ],
              pageInfo: { hasNextPage: true, endCursor: "cursor-page-2" },
            },
          },
        };
      }
      return {
        issue: {
          children: {
            nodes: [
              {
                id: "uuid-2",
                identifier: "TJ-202",
                title: "Current cycle",
                description: "<!-- ghostrail:cycle key=20261227-1430 -->",
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      };
    };

    const source = newSource(requester);
    const result = await source.listSubIssues({ id: "TJ-1", title: "Parent #daily" });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.variables).toEqual({ id: "TJ-1" });
    expect(calls[1]?.variables).toEqual({ id: "TJ-1", after: "cursor-page-2" });
    expect(result.map((i) => i.id)).toEqual(["TJ-101", "TJ-202"]);
  });
});

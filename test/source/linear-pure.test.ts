import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/index.js";
import { buildIssueFilter, parseIssueNodes } from "../../src/source/index.js";

describe("buildIssueFilter", () => {
  it("returns an empty object when nothing is eligible and no team is given", () => {
    const eligible: EligibleFilter = { labels: [], unassigned: false };
    expect(buildIssueFilter(eligible)).toEqual({});
  });

  it("builds the full filter with team, state, assignee, and one label", () => {
    const eligible: EligibleFilter = {
      state: "Todo",
      labels: ["factory"],
      unassigned: true,
    };
    expect(buildIssueFilter(eligible, "TJ")).toEqual({
      team: { key: { eq: "TJ" } },
      state: { name: { eq: "Todo" } },
      assignee: { null: true },
      and: [{ labels: { some: { name: { eq: "factory" } } } }],
    });
  });

  it("omits the assignee key entirely when unassigned is false", () => {
    const eligible: EligibleFilter = {
      state: "Todo",
      labels: [],
      unassigned: false,
    };
    const result = buildIssueFilter(eligible, "TJ");
    expect(result).toEqual({
      team: { key: { eq: "TJ" } },
      state: { name: { eq: "Todo" } },
    });
    expect("assignee" in result).toBe(false);
  });

  it("maps multiple labels to entries in `and`, preserving order", () => {
    const eligible: EligibleFilter = {
      labels: ["alpha", "beta", "gamma"],
      unassigned: false,
    };
    expect(buildIssueFilter(eligible)).toEqual({
      and: [
        { labels: { some: { name: { eq: "alpha" } } } },
        { labels: { some: { name: { eq: "beta" } } } },
        { labels: { some: { name: { eq: "gamma" } } } },
      ],
    });
  });

  it("omits the state key when no state is provided", () => {
    const eligible: EligibleFilter = {
      labels: ["factory"],
      unassigned: true,
    };
    const result = buildIssueFilter(eligible, "TJ");
    expect("state" in result).toBe(false);
    expect(result).toEqual({
      team: { key: { eq: "TJ" } },
      assignee: { null: true },
      and: [{ labels: { some: { name: { eq: "factory" } } } }],
    });
  });

  it("omits the team key when no teamKey is provided", () => {
    const eligible: EligibleFilter = {
      state: "Todo",
      labels: [],
      unassigned: false,
    };
    const result = buildIssueFilter(eligible);
    expect("team" in result).toBe(false);
    expect(result).toEqual({ state: { name: { eq: "Todo" } } });
  });

  it("omits the `and` key when there are no labels", () => {
    const eligible: EligibleFilter = { labels: [], unassigned: true };
    const result = buildIssueFilter(eligible);
    expect("and" in result).toBe(false);
    expect(result).toEqual({ assignee: { null: true } });
  });
});

describe("parseIssueNodes", () => {
  it("returns all valid nodes preserving field values and order", () => {
    const data: Record<string, unknown> = {
      issues: {
        nodes: [
          {
            id: "id-1",
            identifier: "TJ-1",
            title: "First",
            url: "https://linear.app/tj/issue/TJ-1",
          },
          {
            id: "id-2",
            identifier: "TJ-2",
            title: "Second",
            url: "https://linear.app/tj/issue/TJ-2",
          },
        ],
      },
    };
    expect(parseIssueNodes(data)).toEqual([
      {
        id: "id-1",
        identifier: "TJ-1",
        title: "First",
        url: "https://linear.app/tj/issue/TJ-1",
      },
      {
        id: "id-2",
        identifier: "TJ-2",
        title: "Second",
        url: "https://linear.app/tj/issue/TJ-2",
      },
    ]);
  });

  it("skips a node that is missing the url field", () => {
    const data: Record<string, unknown> = {
      issues: {
        nodes: [
          { id: "id-1", identifier: "TJ-1", title: "First" },
          {
            id: "id-2",
            identifier: "TJ-2",
            title: "Second",
            url: "https://linear.app/tj/issue/TJ-2",
          },
        ],
      },
    };
    expect(parseIssueNodes(data)).toEqual([
      {
        id: "id-2",
        identifier: "TJ-2",
        title: "Second",
        url: "https://linear.app/tj/issue/TJ-2",
      },
    ]);
  });

  it("skips a node missing any single field (id)", () => {
    const data: Record<string, unknown> = {
      issues: {
        nodes: [{ identifier: "TJ-1", title: "First", url: "https://x/1" }],
      },
    };
    expect(parseIssueNodes(data)).toEqual([]);
  });

  it("skips a node with a non-string field", () => {
    const data: Record<string, unknown> = {
      issues: {
        nodes: [
          {
            id: "id-1",
            identifier: "TJ-1",
            title: 123,
            url: "https://x/1",
          },
        ],
      },
    };
    expect(parseIssueNodes(data)).toEqual([]);
  });

  it("skips null nodes but keeps valid ones", () => {
    const data: Record<string, unknown> = {
      issues: {
        nodes: [null, { id: "id-2", identifier: "TJ-2", title: "Second", url: "https://x/2" }],
      },
    };
    expect(parseIssueNodes(data)).toEqual([
      { id: "id-2", identifier: "TJ-2", title: "Second", url: "https://x/2" },
    ]);
  });

  it("skips non-object nodes (strings, numbers, arrays)", () => {
    const data: Record<string, unknown> = {
      issues: { nodes: ["x", 5, ["a"]] },
    };
    expect(parseIssueNodes(data)).toEqual([]);
  });

  it("returns [] when there is no issues key", () => {
    expect(parseIssueNodes({})).toEqual([]);
  });

  it("returns [] when issues has no nodes", () => {
    expect(parseIssueNodes({ issues: {} })).toEqual([]);
  });

  it("returns [] when nodes is not an array", () => {
    expect(parseIssueNodes({ issues: { nodes: "x" } })).toEqual([]);
  });

  it("returns [] when issues is null", () => {
    expect(parseIssueNodes({ issues: null })).toEqual([]);
  });

  it("never throws for arbitrary object input", () => {
    const weirdInputs: Record<string, unknown>[] = [
      {},
      { issues: 42 },
      { issues: [] },
      { issues: { nodes: null } },
      { issues: { nodes: [undefined, null, {}, { id: 1 }] } },
      { unrelated: { deeply: { nested: true } } },
    ];
    for (const input of weirdInputs) {
      expect(() => parseIssueNodes(input)).not.toThrow();
      expect(Array.isArray(parseIssueNodes(input))).toBe(true);
    }
  });
});

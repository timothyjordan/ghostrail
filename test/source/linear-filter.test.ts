import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import {
  type HistoryEntry,
  assigneeClause,
  buildIssueFilter,
  lastAssigneeBeforeBot,
  parseHistory,
} from "../../src/source/linear.js";

describe("assigneeClause (spec-only)", () => {
  it("returns undefined for undefined assignee", () => {
    expect(assigneeClause(undefined)).toBeUndefined();
    expect(assigneeClause(undefined, "u1")).toBeUndefined();
  });

  it("maps 'unassigned' to { null: true }", () => {
    expect(assigneeClause("unassigned")).toEqual({ null: true });
    // viewerId is irrelevant for unassigned
    expect(assigneeClause("unassigned", "u1")).toEqual({ null: true });
  });

  it("maps 'me' to { id: { eq: viewerId } } when viewerId is provided", () => {
    expect(assigneeClause("me", "u1")).toEqual({ id: { eq: "u1" } });
  });

  it("maps 'me' to undefined when viewerId is NOT provided (must not match everyone)", () => {
    expect(assigneeClause("me")).toBeUndefined();
    expect(assigneeClause("me", undefined)).toBeUndefined();
  });

  it("maps an email (contains '@') to { email: { eq: <string> } }", () => {
    expect(assigneeClause("a@b.com")).toEqual({ email: { eq: "a@b.com" } });
    // viewerId does not affect email handling
    expect(assigneeClause("a@b.com", "u1")).toEqual({
      email: { eq: "a@b.com" },
    });
  });

  it("maps any other string (e.g. a uuid) to { id: { eq: <string> } }", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(assigneeClause(uuid)).toEqual({ id: { eq: uuid } });
    expect(assigneeClause("some-random-id", "u1")).toEqual({
      id: { eq: "some-random-id" },
    });
  });
});

describe("buildIssueFilter (spec-only)", () => {
  it("returns {} for empty scope and empty labels", () => {
    expect(buildIssueFilter({ labels: [] })).toEqual({});
    expect(buildIssueFilter({ labels: [] }, {})).toEqual({});
  });

  it("adds team constraint from scope.teamKey", () => {
    expect(buildIssueFilter({ labels: [] }, { teamKey: "TJ" })).toEqual({
      team: { key: { eq: "TJ" } },
    });
  });

  it("adds project constraint from scope.project", () => {
    expect(buildIssueFilter({ labels: [] }, { project: "EchoTime" })).toEqual({
      project: { name: { eq: "EchoTime" } },
    });
  });

  it("adds state constraint from eligible.state", () => {
    expect(buildIssueFilter({ labels: [], state: "Todo" })).toEqual({
      state: { name: { eq: "Todo" } },
    });
  });

  it("adds assignee clause when defined (email)", () => {
    expect(buildIssueFilter({ labels: [], assignee: "a@b.com" })).toEqual({
      assignee: { email: { eq: "a@b.com" } },
    });
  });

  it("adds assignee clause 'unassigned'", () => {
    expect(buildIssueFilter({ labels: [], assignee: "unassigned" })).toEqual({
      assignee: { null: true },
    });
  });

  it("adds assignee clause 'me' with viewerId", () => {
    expect(buildIssueFilter({ labels: [], assignee: "me" }, { viewerId: "u1" })).toEqual({
      assignee: { id: { eq: "u1" } },
    });
  });

  it("omits assignee key entirely for 'me' with NO viewerId", () => {
    const result = buildIssueFilter({ labels: [], assignee: "me" });
    expect(result).toEqual({});
    expect(result).not.toHaveProperty("assignee");
  });

  it("omits assignee key entirely for undefined assignee", () => {
    const result = buildIssueFilter({ labels: [] });
    expect(result).not.toHaveProperty("assignee");
  });

  it("adds a single label as an 'and' array of one clause", () => {
    expect(buildIssueFilter({ labels: ["factory"] })).toEqual({
      and: [{ labels: { some: { name: { eq: "factory" } } } }],
    });
  });

  it("maps multiple labels to one 'and' clause per label (cumulative AND)", () => {
    expect(buildIssueFilter({ labels: ["factory", "urgent"] })).toEqual({
      and: [
        { labels: { some: { name: { eq: "factory" } } } },
        { labels: { some: { name: { eq: "urgent" } } } },
      ],
    });
  });

  it("does not add an 'and' key when labels is empty", () => {
    const result = buildIssueFilter({ labels: [] });
    expect(result).not.toHaveProperty("and");
  });

  it("combines all provided constraints (spec example, deep-equals)", () => {
    const eligible: EligibleFilter = {
      state: "Todo",
      labels: ["factory"],
      assignee: "me",
    };
    const result = buildIssueFilter(eligible, {
      teamKey: "TJ",
      project: "EchoTime",
      viewerId: "u1",
    });
    expect(result).toEqual({
      team: { key: { eq: "TJ" } },
      project: { name: { eq: "EchoTime" } },
      state: { name: { eq: "Todo" } },
      assignee: { id: { eq: "u1" } },
      and: [{ labels: { some: { name: { eq: "factory" } } } }],
    });
  });

  it("with assignee 'me' and NO viewerId, still applies the other constraints but omits assignee", () => {
    const result = buildIssueFilter(
      { state: "Todo", labels: ["factory"], assignee: "me" },
      { teamKey: "TJ", project: "EchoTime" },
    );
    expect(result).toEqual({
      team: { key: { eq: "TJ" } },
      project: { name: { eq: "EchoTime" } },
      state: { name: { eq: "Todo" } },
      and: [{ labels: { some: { name: { eq: "factory" } } } }],
    });
    expect(result).not.toHaveProperty("assignee");
  });
});

describe("parseHistory (spec-only)", () => {
  it("returns [] when nodes is missing", () => {
    expect(parseHistory({})).toEqual([]);
    expect(parseHistory({ issue: {} })).toEqual([]);
    expect(parseHistory({ issue: { history: {} } })).toEqual([]);
  });

  it("returns [] when nodes is not an array", () => {
    expect(parseHistory({ issue: { history: { nodes: "not-an-array" } } })).toEqual([]);
    expect(parseHistory({ issue: { history: { nodes: null } } })).toEqual([]);
    expect(parseHistory({ issue: { history: { nodes: 42 } } })).toEqual([]);
  });

  it("parses a well-formed node with both assignees", () => {
    const data = {
      issue: {
        history: {
          nodes: [
            {
              createdAt: "2026-01-01T00:00:00Z",
              fromAssignee: { id: "alice" },
              toAssignee: { id: "bob" },
            },
          ],
        },
      },
    };
    expect(parseHistory(data)).toEqual([
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: "alice",
        toAssigneeId: "bob",
      },
    ]);
  });

  it("treats missing/null assignee objects as null ids", () => {
    const data = {
      issue: {
        history: {
          nodes: [
            {
              createdAt: "2026-01-01T00:00:00Z",
              fromAssignee: null,
              toAssignee: { id: "bob" },
            },
            {
              createdAt: "2026-01-02T00:00:00Z",
              toAssignee: null,
            },
          ],
        },
      },
    };
    expect(parseHistory(data)).toEqual([
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: null,
        toAssigneeId: "bob",
      },
      {
        createdAt: "2026-01-02T00:00:00Z",
        fromAssigneeId: null,
        toAssigneeId: null,
      },
    ]);
  });

  it("treats non-string assignee ids as null", () => {
    const data = {
      issue: {
        history: {
          nodes: [
            {
              createdAt: "2026-01-01T00:00:00Z",
              fromAssignee: { id: 123 },
              toAssignee: { id: { nested: true } },
            },
          ],
        },
      },
    };
    expect(parseHistory(data)).toEqual([
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: null,
        toAssigneeId: null,
      },
    ]);
  });

  it("skips nodes whose createdAt is not a string", () => {
    const data = {
      issue: {
        history: {
          nodes: [
            {
              createdAt: 1234567890,
              fromAssignee: { id: "alice" },
              toAssignee: { id: "bob" },
            },
            {
              // missing createdAt
              fromAssignee: { id: "carol" },
              toAssignee: { id: "dave" },
            },
            {
              createdAt: "2026-03-01T00:00:00Z",
              fromAssignee: { id: "eve" },
              toAssignee: { id: "frank" },
            },
          ],
        },
      },
    };
    expect(parseHistory(data)).toEqual([
      {
        createdAt: "2026-03-01T00:00:00Z",
        fromAssigneeId: "eve",
        toAssigneeId: "frank",
      },
    ]);
  });
});

describe("lastAssigneeBeforeBot (spec-only)", () => {
  it("returns null when no entry has toAssigneeId === botId", () => {
    const history: HistoryEntry[] = [
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: "alice",
        toAssigneeId: "carol",
      },
    ];
    expect(lastAssigneeBeforeBot(history, "bot")).toBeNull();
  });

  it("returns null for empty history", () => {
    expect(lastAssigneeBeforeBot([], "bot")).toBeNull();
  });

  it("picks the fromAssigneeId of the most recent to-bot entry (spec example)", () => {
    const history: HistoryEntry[] = [
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: "alice",
        toAssigneeId: "bot",
      },
      {
        createdAt: "2026-02-01T00:00:00Z",
        fromAssigneeId: "bob",
        toAssigneeId: "bot",
      },
    ];
    expect(lastAssigneeBeforeBot(history, "bot")).toBe("bob");
  });

  it("compares ISO-8601 lexicographically regardless of array order", () => {
    const history: HistoryEntry[] = [
      {
        createdAt: "2026-02-01T00:00:00Z",
        fromAssigneeId: "bob",
        toAssigneeId: "bot",
      },
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: "alice",
        toAssigneeId: "bot",
      },
    ];
    expect(lastAssigneeBeforeBot(history, "bot")).toBe("bob");
  });

  it("returns null when the most recent to-bot entry had a null prior assignee", () => {
    const history: HistoryEntry[] = [
      {
        createdAt: "2026-01-01T00:00:00Z",
        fromAssigneeId: "alice",
        toAssigneeId: "bot",
      },
      {
        createdAt: "2026-02-01T00:00:00Z",
        fromAssigneeId: null,
        toAssigneeId: "bot",
      },
    ];
    expect(lastAssigneeBeforeBot(history, "bot")).toBeNull();
  });

  it("ignores to-bot entries that are not the most recent", () => {
    const history: HistoryEntry[] = [
      {
        createdAt: "2026-05-01T00:00:00Z",
        fromAssigneeId: "eve",
        toAssigneeId: "someone-else",
      },
      {
        createdAt: "2026-03-01T00:00:00Z",
        fromAssigneeId: "carol",
        toAssigneeId: "bot",
      },
      {
        createdAt: "2026-04-01T00:00:00Z",
        fromAssigneeId: "dave",
        toAssigneeId: "bot",
      },
    ];
    expect(lastAssigneeBeforeBot(history, "bot")).toBe("dave");
  });
});

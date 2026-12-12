import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";
import { GitHubIssuesSource } from "../../src/source/github.js";
import { LinearSource, buildIssueFilter } from "../../src/source/linear.js";

const BASE = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

describe("[source.eligible].exclude_labels and [triage.eligible].exclude_labels config parsing", () => {
  it("accepts a single string or string array on both source.eligible and triage.eligible", () => {
    const single = parseConfig(`${BASE}
[source.eligible]
state = "Todo"
exclude_labels = "alert"

[triage]
prompt = "prompts/triage.md"
[triage.eligible]
exclude_labels = ["tripwire", "ops"]
`);
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(single.value.source.eligible.excludeLabels).toEqual(["alert"]);
    expect(single.value.triage?.eligible.excludeLabels).toEqual(["tripwire", "ops"]);
  });

  it("rejects empty strings or non-string entries", () => {
    const bad = parseConfig(`${BASE}
[source.eligible]
exclude_labels = ["alert", ""]

[triage]
prompt = "prompts/triage.md"
[triage.eligible]
exclude_labels = 42
`);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.some((e) => e.path === "source.eligible.exclude_labels")).toBe(true);
    expect(bad.errors.some((e) => e.path === "triage.eligible.exclude_labels")).toBe(true);
  });
});

describe("LinearSource exclude_labels filtering", () => {
  it("pushes exclude_labels into buildIssueFilter via labels.every.name.neqIgnoreCase and omits and when unset", () => {
    const withoutExclude = buildIssueFilter({ state: "Todo", labels: [] }, { teamKey: "TJ" });
    expect(withoutExclude).toEqual({
      team: { key: { eq: "TJ" } },
      state: { name: { eq: "Todo" } },
    });
    expect("and" in withoutExclude).toBe(false);

    const withExcludeOnly = buildIssueFilter(
      { state: "Todo", labels: [], excludeLabels: ["needs-design", "tripwire"] },
      { teamKey: "TJ" },
    );
    expect(withExcludeOnly).toEqual({
      team: { key: { eq: "TJ" } },
      state: { name: { eq: "Todo" } },
      and: [
        { labels: { every: { name: { neqIgnoreCase: "needs-design" } } } },
        { labels: { every: { name: { neqIgnoreCase: "tripwire" } } } },
      ],
    });

    const withBoth = buildIssueFilter(
      { state: "Todo", labels: ["content"], excludeLabels: ["alert"] },
      { teamKey: "TJ" },
    );
    expect(withBoth.and).toEqual([
      { labels: { some: { name: { eq: "content" } } } },
      { labels: { every: { name: { neqIgnoreCase: "alert" } } } },
    ]);
  });

  it("filters out root and child issues carrying any excluded label (case-insensitive) while keeping unlabeled issues", async () => {
    const requester = async () => ({
      issues: {
        nodes: [
          {
            id: "u1",
            identifier: "TJ-1",
            title: "Normal unlabeled task",
            labels: { nodes: [] },
          },
          {
            id: "u2",
            identifier: "TJ-2",
            title: "Tripwire alert",
            labels: { nodes: [{ name: "Tripwire-Alert" }] },
          },
          {
            id: "u3",
            identifier: "TJ-3",
            title: "Epic with mixed children",
            labels: { nodes: [{ name: "epic" }] },
            children: {
              nodes: [
                {
                  id: "c1",
                  identifier: "TJ-4",
                  title: "Normal child",
                  labels: { nodes: [] },
                  state: { name: "Todo", type: "unstarted" },
                },
                {
                  id: "c2",
                  identifier: "TJ-5",
                  title: "Excluded ops child",
                  labels: { nodes: [{ name: "OPS" }] },
                  state: { name: "Todo", type: "unstarted" },
                },
              ],
            },
          },
        ],
      },
    });

    const source = new LinearSource(requester, {
      team: "TJ",
      eligible: { state: "Todo", labels: [], excludeLabels: ["tripwire-alert", "ops"] },
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["TJ-1", "TJ-4"]);
  });
});

describe("GitHubIssuesSource exclude_labels filtering", () => {
  it("filters out issues and sub-issues carrying any excluded label (case-insensitive)", async () => {
    const source = new GitHubIssuesSource(
      async (args) => {
        const joined = args.join(" ");
        if (joined.includes("/sub_issues")) {
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              {
                id: 301,
                number: 31,
                title: "Keep child",
                state: "open",
                author_association: "OWNER",
                assignees: [],
                labels: [{ name: "content" }],
              },
              {
                id: 302,
                number: 32,
                title: "Skip excluded child",
                state: "open",
                author_association: "OWNER",
                assignees: [],
                labels: [{ name: "Alert" }],
              },
            ]),
            stderr: "",
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 101,
              number: 1,
              title: "Normal unlabeled issue",
              state: "open",
              author_association: "OWNER",
              assignees: [],
              labels: [],
            },
            {
              id: 102,
              number: 2,
              title: "Tripwire alert",
              state: "open",
              author_association: "OWNER",
              assignees: [],
              labels: [{ name: "TRIPWIRE" }],
            },
            {
              id: 103,
              number: 3,
              title: "Parent epic",
              state: "open",
              author_association: "OWNER",
              assignees: [],
              labels: [],
              sub_issues_summary: { total: 2 },
            },
          ]),
          stderr: "",
        };
      },
      {
        repo: "acme/docs",
        eligible: { labels: [], excludeLabels: ["tripwire", "alert"] },
      },
    );

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-1", "GH-31"]);
  });
});

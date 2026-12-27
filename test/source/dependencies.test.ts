import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import {
  type BlockerRef,
  type DependencyRoot,
  hasAllLabels,
  parseDependencyRoots,
  resolveBlockers,
  resolveEpicDependencies,
} from "../../src/source/dependencies.js";

/**
 * Oracle: `specs/epic-dependencies.spec.md` ("Epics and dependencies", TJ-1638),
 * not the implementation. These are pure-function tests: no network, no fake
 * Linear server needed.
 */

function blockerNode(opts: {
  identifier: string;
  stateType?: string;
  labels?: string[];
  parentLabels?: string[];
  /** Defaults to `blocks`, the only relation type that blocks anything. */
  type?: string;
}): Record<string, unknown> {
  return {
    type: opts.type ?? "blocks",
    issue: {
      identifier: opts.identifier,
      state: opts.stateType === undefined ? undefined : { type: opts.stateType },
      labels: { nodes: (opts.labels ?? []).map((name) => ({ name })) },
      ...(opts.parentLabels === undefined
        ? {}
        : { parent: { labels: { nodes: opts.parentLabels.map((name) => ({ name })) } } }),
    },
  };
}

function issuesPayload(nodes: unknown[]): Record<string, unknown> {
  return { issues: { nodes } };
}

describe("hasAllLabels", () => {
  it("is true when every required label is present", () => {
    expect(hasAllLabels(["factory", "urgent"], ["factory"])).toBe(true);
  });

  it("is false when a required label is missing", () => {
    expect(hasAllLabels(["urgent"], ["factory"])).toBe(false);
  });

  it("is vacuously true when nothing is required", () => {
    expect(hasAllLabels([], [])).toBe(true);
    expect(hasAllLabels(["anything"], [])).toBe(true);
  });
});

describe("resolveBlockers", () => {
  it("is ready when there are no blockers", () => {
    expect(resolveBlockers([])).toEqual({ ready: true, outOfScope: false });
  });

  it("is ready when every blocker is done", () => {
    const blockers: BlockerRef[] = [
      { identifier: "TJ-1", done: true, inScope: true },
      { identifier: "TJ-2", done: true, inScope: false },
    ];
    expect(resolveBlockers(blockers)).toEqual({ ready: true, outOfScope: false });
  });

  it("waits quietly on an incomplete in-scope blocker", () => {
    const blockers: BlockerRef[] = [{ identifier: "TJ-1", done: false, inScope: true }];
    expect(resolveBlockers(blockers)).toEqual({ ready: false, outOfScope: false });
  });

  it("flags an incomplete out-of-scope blocker by identifier", () => {
    const blockers: BlockerRef[] = [{ identifier: "TJ-9", done: false, inScope: false }];
    expect(resolveBlockers(blockers)).toEqual({
      ready: false,
      blockedBy: "TJ-9",
      outOfScope: true,
    });
  });

  it("the out-of-scope blocker wins even alongside an incomplete in-scope one", () => {
    const blockers: BlockerRef[] = [
      { identifier: "TJ-1", done: false, inScope: true },
      { identifier: "TJ-9", done: false, inScope: false },
    ];
    const verdict = resolveBlockers(blockers);
    expect(verdict.ready).toBe(false);
    expect(verdict.outOfScope).toBe(true);
    expect(verdict.blockedBy).toBe("TJ-9");
  });
});

describe("parseDependencyRoots", () => {
  const required = ["factory"];

  it("parses a childless root with no blockers into an empty-children, empty-blockers root", () => {
    const data = issuesPayload([
      { id: "u-1", identifier: "TJ-1", title: "Fix it", url: "https://x/TJ-1" },
    ]);
    const roots = parseDependencyRoots(data, required);
    expect(roots).toEqual([
      {
        id: "u-1",
        identifier: "TJ-1",
        title: "Fix it",
        url: "https://x/TJ-1",
        blockers: [],
        children: [],
      },
    ]);
  });

  it("parses a root's own blockers and marks scope via own labels or the blocker's parent labels", () => {
    const data = issuesPayload([
      {
        id: "u-1",
        identifier: "TJ-1",
        title: "Fix it",
        inverseRelations: {
          nodes: [
            blockerNode({ identifier: "TJ-8", stateType: "started", labels: ["factory"] }),
            blockerNode({ identifier: "TJ-9", stateType: "started", parentLabels: ["factory"] }),
            blockerNode({ identifier: "TJ-10", stateType: "started", labels: ["unrelated"] }),
          ],
        },
      },
    ]);
    const roots = parseDependencyRoots(data, required);
    expect(roots[0]?.blockers).toEqual([
      { identifier: "TJ-8", done: false, inScope: true },
      { identifier: "TJ-9", done: false, inScope: true },
      { identifier: "TJ-10", done: false, inScope: false },
    ]);
  });

  it("treats completed and canceled blockers as done, and anything else as not done", () => {
    const data = issuesPayload([
      {
        id: "u-1",
        identifier: "TJ-1",
        title: "Fix it",
        inverseRelations: {
          nodes: [
            blockerNode({ identifier: "TJ-1a", stateType: "completed" }),
            blockerNode({ identifier: "TJ-1b", stateType: "canceled" }),
            blockerNode({ identifier: "TJ-1c", stateType: "started" }),
            blockerNode({ identifier: "TJ-1d", stateType: "backlog" }),
          ],
        },
      },
    ]);
    const roots = parseDependencyRoots(data, required);
    const done = new Map(roots[0]?.blockers.map((b) => [b.identifier, b.done]));
    expect(done.get("TJ-1a")).toBe(true);
    expect(done.get("TJ-1b")).toBe(true);
    expect(done.get("TJ-1c")).toBe(false);
    expect(done.get("TJ-1d")).toBe(false);
  });

  it("parses children with state, assignee, and their own blockers", () => {
    const data = issuesPayload([
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        children: {
          nodes: [
            {
              id: "u-1",
              identifier: "TJ-101",
              title: "Sub 1",
              state: { name: "Todo", type: "unstarted" },
              assignee: null,
              inverseRelations: { nodes: [] },
            },
            {
              id: "u-2",
              identifier: "TJ-102",
              title: "Sub 2",
              state: { name: "Todo", type: "unstarted" },
              assignee: { id: "user-1", email: "a@example.com" },
              inverseRelations: {
                nodes: [blockerNode({ identifier: "TJ-101", stateType: "unstarted" })],
              },
            },
          ],
        },
      },
    ]);
    const roots = parseDependencyRoots(data, required);
    expect(roots[0]?.children).toHaveLength(2);
    const [sub1, sub2] = roots[0]?.children ?? [];
    expect(sub1).toMatchObject({ identifier: "TJ-101", stateName: "Todo", assigneeId: null });
    expect(sub2).toMatchObject({
      identifier: "TJ-102",
      assigneeId: "user-1",
      assigneeEmail: "a@example.com",
    });
    expect(sub2?.blockers).toEqual([{ identifier: "TJ-101", done: false, inScope: false }]);
  });

  it("skips malformed nodes and never throws on external data", () => {
    expect(() =>
      parseDependencyRoots({ issues: { nodes: "not-an-array" } }, required),
    ).not.toThrow();
    expect(parseDependencyRoots({ issues: { nodes: "not-an-array" } }, required)).toEqual([]);
    expect(parseDependencyRoots(null as unknown as Record<string, unknown>, required)).toEqual([]);
    const data = issuesPayload([
      null,
      42,
      { id: "u-1" },
      { id: "u-1", identifier: "TJ-1", title: "ok" },
    ]);
    expect(parseDependencyRoots(data, required)).toEqual([
      { id: "u-1", identifier: "TJ-1", title: "ok", blockers: [], children: [] },
    ]);
  });
});

describe("resolveEpicDependencies", () => {
  const baseEligible: EligibleFilter = { labels: ["factory"] };

  it("a childless root with no blockers is workable", () => {
    const roots: DependencyRoot[] = [
      { id: "u-1", identifier: "TJ-1", title: "Atomic", blockers: [], children: [] },
    ];
    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable).toEqual([{ identifier: "TJ-1", title: "Atomic" }]);
    expect(result.blockedOutOfScope).toEqual([]);
  });

  it("a childless root blocked by an out-of-scope dependency is reported, not workable", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-1",
        identifier: "TJ-1",
        title: "Atomic",
        blockers: [{ identifier: "TJ-9", done: false, inScope: false }],
        children: [],
      },
    ];
    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable).toEqual([]);
    expect(result.blockedOutOfScope).toEqual([
      { item: { identifier: "TJ-1", title: "Atomic" }, blockerIdentifier: "TJ-9" },
    ]);
  });

  it("an epic (a root with children) is never itself workable", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          {
            id: "u-1",
            identifier: "TJ-101",
            title: "Sub 1",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [],
          },
        ],
      },
    ];
    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable.map((item) => item.identifier)).toEqual(["TJ-101"]);
    expect(result.workable.some((item) => item.identifier === "TJ-100")).toBe(false);
  });

  it("a ready child is workable; a child blocked by an in-scope sibling waits quietly", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          {
            id: "u-1",
            identifier: "TJ-101",
            title: "Sub 1",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [],
          },
          {
            id: "u-2",
            identifier: "TJ-102",
            title: "Sub 2",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [{ identifier: "TJ-101", done: false, inScope: true }],
          },
        ],
      },
    ];
    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable.map((item) => item.identifier)).toEqual(["TJ-101"]);
    expect(result.blockedOutOfScope).toEqual([]);
  });

  it("a child blocked by an out-of-scope dependency is reported and excluded", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          {
            id: "u-1",
            identifier: "TJ-101",
            title: "Sub 1",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [{ identifier: "OTHER-5", done: false, inScope: false }],
          },
        ],
      },
    ];
    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable).toEqual([]);
    expect(result.blockedOutOfScope).toEqual([
      { item: { identifier: "TJ-101", title: "Sub 1" }, blockerIdentifier: "OTHER-5" },
    ]);
  });

  it("excludes an already-completed or canceled child even with no blockers", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          {
            id: "u-1",
            identifier: "TJ-101",
            title: "Done already",
            stateType: "completed",
            assigneeId: null,
            blockers: [],
          },
        ],
      },
    ];
    expect(resolveEpicDependencies(roots, baseEligible).workable).toEqual([]);
  });

  it("filters children by the configured eligible.state, same as the top-level query would", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          {
            id: "u-1",
            identifier: "TJ-101",
            title: "In Backlog",
            stateName: "Backlog",
            stateType: "backlog",
            assigneeId: null,
            blockers: [],
          },
          {
            id: "u-2",
            identifier: "TJ-102",
            title: "In Todo",
            stateName: "Todo",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [],
          },
        ],
      },
    ];
    const result = resolveEpicDependencies(roots, { labels: ["factory"], state: "Todo" });
    expect(result.workable.map((item) => item.identifier)).toEqual(["TJ-102"]);
  });

  it("filters children by eligible.assignee: unassigned, me, and email", () => {
    const childFor = (id: string, assigneeId: string | null, assigneeEmail?: string) => ({
      id: `u-${id}`,
      identifier: id,
      title: id,
      stateType: "unstarted",
      assigneeId,
      ...(assigneeEmail === undefined ? {} : { assigneeEmail }),
      blockers: [],
    });
    const roots: DependencyRoot[] = [
      {
        id: "u-epic",
        identifier: "TJ-100",
        title: "Epic",
        blockers: [],
        children: [
          childFor("TJ-1", null),
          childFor("TJ-2", "bot-1"),
          childFor("TJ-3", "user-2", "person@example.com"),
        ],
      },
    ];

    expect(
      resolveEpicDependencies(roots, { labels: [], assignee: "unassigned" }).workable.map(
        (i) => i.identifier,
      ),
    ).toEqual(["TJ-1"]);

    expect(
      resolveEpicDependencies(roots, { labels: [], assignee: "me" }, "bot-1").workable.map(
        (i) => i.identifier,
      ),
    ).toEqual(["TJ-2"]);

    expect(
      resolveEpicDependencies(roots, { labels: [], assignee: "person@example.com" }).workable.map(
        (i) => i.identifier,
      ),
    ).toEqual(["TJ-3"]);
  });

  it("treats a recurring root with child sub-issues as directly workable instead of an epic", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-recur",
        identifier: "TJ-2312",
        title: "Weekly provider freshness check #weekly",
        blockers: [],
        children: [
          {
            id: "u-cycle-1",
            identifier: "TJ-2315",
            title: "Weekly provider freshness check (2026-12-20)",
            description: "Check providers\n\n<!-- ghostrail:cycle key=initial -->",
            stateName: "Todo",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [],
          },
        ],
      },
    ];

    const result = resolveEpicDependencies(roots, { labels: ["factory"], state: "Todo" });
    expect(result.workable.map((item) => item.identifier)).toEqual(["TJ-2312"]);
    expect(result.blockedOutOfScope).toEqual([]);
  });

  it("still gates a recurring root with children on its own blockers", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-recur",
        identifier: "TJ-2312",
        title: "Weekly report",
        description: "Run #weekly",
        blockers: [{ identifier: "OTHER-9", done: false, inScope: false }],
        children: [
          {
            id: "u-cycle-1",
            identifier: "TJ-2315",
            title: "Weekly report (2026-12-20)",
            description: "<!-- ghostrail:cycle key=initial -->",
            stateType: "unstarted",
            assigneeId: null,
            blockers: [],
          },
        ],
      },
    ];

    const result = resolveEpicDependencies(roots, baseEligible);
    expect(result.workable).toEqual([]);
    expect(result.blockedOutOfScope).toEqual([
      {
        item: { identifier: "TJ-2312", title: "Weekly report", description: "Run #weekly" },
        blockerIdentifier: "OTHER-9",
      },
    ]);
  });

  it("excludes top-level cycle child sub-issues from eligibility even when eligible.labels is empty", () => {
    const roots: DependencyRoot[] = [
      {
        id: "u-cycle-1",
        identifier: "TJ-2315",
        title: "Weekly provider freshness check (2026-12-27)",
        description: "Check providers\n\n<!-- ghostrail:cycle key=20261227-1430 -->",
        blockers: [],
        children: [],
      },
      {
        id: "u-normal",
        identifier: "TJ-2316",
        title: "Normal task",
        blockers: [],
        children: [],
      },
    ];

    const result = resolveEpicDependencies(roots, { labels: [] });
    expect(result.workable.map((item) => item.identifier)).toEqual(["TJ-2316"]);
  });
});


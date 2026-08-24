/**
 * Adversarial tests for `parseDependencyRoots`.
 *
 * Oracle: `specs/linear-query-validity.spec.md` (the request's `specText`) plus
 * the unchanged blocker rules it defers to in `specs/epic-dependencies.spec.md`,
 * plus the exported type facade. The implementation was not read.
 *
 * The load-bearing claims under test:
 *   - "A blocker is the other side of a `blocks` relation, and only that."
 *   - "A relation of any other type (`related`, `duplicate`, or a type Linear
 *      adds later) is not a blocker and must not delay an item."
 *   - "A relation node that does not say what type it is, is not a blocker.
 *      Absence is not evidence."
 *   - "`completed` and `canceled` are done."
 *   - "in scope means the blocker or its parent carries every required label."
 *   - "Malformed nodes are skipped rather than thrown on: this is external data."
 */
import { describe, expect, it } from "vitest";

import { parseDependencyRoots } from "../../src/source/dependencies.js";

const FACTORY = "factory";

/** Build one `inverseRelations` node. `type` is spread in only when provided. */
function relation(
  type: unknown,
  issue: Record<string, unknown> | null | undefined,
  opts: { omitType?: boolean } = {},
): Record<string, unknown> {
  const node: Record<string, unknown> = { issue };
  if (!opts.omitType) node.type = type;
  return node;
}

/** Build the `issue` side of a relation node. */
function blockerIssue(
  identifier: string,
  opts: {
    stateType?: string | null;
    labels?: string[] | null;
    parentIdentifier?: string;
    parentLabels?: string[] | null;
    omitState?: boolean;
    omitLabels?: boolean;
    omitParent?: boolean;
  } = {},
): Record<string, unknown> {
  const issue: Record<string, unknown> = { identifier };
  if (!opts.omitState) issue.state = { type: opts.stateType ?? "started" };
  if (!opts.omitLabels) {
    issue.labels = { nodes: (opts.labels ?? []).map((name) => ({ name })) };
  }
  if (!opts.omitParent && opts.parentIdentifier !== undefined) {
    issue.parent = {
      identifier: opts.parentIdentifier,
      labels: { nodes: (opts.parentLabels ?? []).map((name) => ({ name })) },
    };
  }
  return issue;
}

/** A `blocks` relation to an unfinished, in-scope issue unless overridden. */
function blocks(
  identifier: string,
  opts: Parameters<typeof blockerIssue>[1] = {},
): Record<string, unknown> {
  return relation("blocks", blockerIssue(identifier, opts));
}

function root(
  identifier: string,
  opts: {
    relations?: unknown[];
    children?: unknown[];
    omitRelations?: boolean;
    omitChildren?: boolean;
    extra?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  const node: Record<string, unknown> = {
    id: `id-${identifier}`,
    identifier,
    title: `Title ${identifier}`,
    ...(opts.extra ?? {}),
  };
  if (!opts.omitRelations) node.inverseRelations = { nodes: opts.relations ?? [] };
  if (!opts.omitChildren) node.children = { nodes: opts.children ?? [] };
  return node;
}

function child(
  identifier: string,
  opts: {
    relations?: unknown[];
    omitRelations?: boolean;
    extra?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  const node: Record<string, unknown> = {
    id: `id-${identifier}`,
    identifier,
    title: `Title ${identifier}`,
    ...(opts.extra ?? {}),
  };
  if (!opts.omitRelations) node.inverseRelations = { nodes: opts.relations ?? [] };
  return node;
}

function payload(nodes: unknown[]): Record<string, unknown> {
  return { issues: { nodes } };
}

/** The single root of a single-root payload, asserted to exist. */
function onlyRoot(nodes: unknown[], required: string[] = [FACTORY]) {
  const roots = parseDependencyRoots(payload(nodes), required);
  expect(roots).toHaveLength(1);
  const [root] = roots;
  if (root === undefined) throw new Error("expected exactly one parsed root");
  return root;
}

describe("parseDependencyRoots: only a `blocks` relation produces a blocker", () => {
  it("turns a `blocks` inverse relation into a blocker", () => {
    const parsed = onlyRoot([root("TJ-1", { relations: [blocks("TJ-9")] })]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-9"]);
  });

  it("does not treat a `related` relation as a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("related", blockerIssue("TJ-9"))] }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a `duplicate` relation as a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("duplicate", blockerIssue("TJ-9"))] }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a relation type Linear adds later as a blocker", () => {
    // The spec is explicit that an unknown/future type must not delay an item,
    // so the selection has to be an allow-list, not a deny-list.
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("similar", blockerIssue("TJ-9")),
          relation("supersedes", blockerIssue("TJ-8")),
        ],
      }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat `blocked` as a blocking relation (no prefix matching)", () => {
    // `"blocks".startsWith("block")` and `"blocked".includes("block")` both pass;
    // only an exact match on `blocks` is a blocker.
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("blocked", blockerIssue("TJ-9"))] }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a longer type that merely starts with `blocks` as a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("blocks_softly", blockerIssue("TJ-9"))] }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a relation with no `type` field at all as a blocker", () => {
    // "Absence is not evidence": an untyped node would otherwise stall an item
    // behind a merely related issue, and that stall is the invisible failure.
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [relation(undefined, blockerIssue("TJ-9"), { omitType: true })],
      }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat an explicitly undefined `type` as a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation(undefined, blockerIssue("TJ-9"))] }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a null `type` as a blocker", () => {
    const parsed = onlyRoot([root("TJ-1", { relations: [relation(null, blockerIssue("TJ-9"))] })]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat an empty-string `type` as a blocker", () => {
    const parsed = onlyRoot([root("TJ-1", { relations: [relation("", blockerIssue("TJ-9"))] })]);

    expect(parsed.blockers).toEqual([]);
  });

  it("does not treat a non-string `type` as a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation(1, blockerIssue("TJ-9")),
          relation(true, blockerIssue("TJ-8")),
          relation({ name: "blocks" }, blockerIssue("TJ-7")),
        ],
      }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });

  it("keeps only the `blocks` relations from a mixed list, in payload order", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("related", blockerIssue("TJ-100")),
          blocks("TJ-A"),
          relation("duplicate", blockerIssue("TJ-101")),
          relation(undefined, blockerIssue("TJ-102"), { omitType: true }),
          blocks("TJ-B"),
          relation("similar", blockerIssue("TJ-103")),
          blocks("TJ-C"),
        ],
      }),
    ]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-A", "TJ-B", "TJ-C"]);
  });

  it("returns no blockers when a root has only non-blocking relations", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("related", blockerIssue("TJ-9")),
          relation("duplicate", blockerIssue("TJ-8")),
        ],
      }),
    ]);

    expect(parsed.blockers).toEqual([]);
  });
});

describe("parseDependencyRoots: blockers on children", () => {
  it("applies the relation-type rule to children as well as roots", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        children: [
          child("TJ-2", {
            relations: [
              relation("related", blockerIssue("TJ-90")),
              blocks("TJ-91"),
              relation(undefined, blockerIssue("TJ-92"), { omitType: true }),
            ],
          }),
        ],
      }),
    ]);

    expect(parsed.children).toHaveLength(1);
    expect(parsed.children[0]?.blockers.map((b) => b.identifier)).toEqual(["TJ-91"]);
  });

  it("gives a child with only non-blocking relations an empty blocker list", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        children: [child("TJ-2", { relations: [relation("duplicate", blockerIssue("TJ-90"))] })],
      }),
    ]);

    expect(parsed.children[0]?.blockers).toEqual([]);
  });

  it("parses a root's own blockers and its children's blockers independently", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [blocks("TJ-ROOTBLOCK"), relation("related", blockerIssue("TJ-X"))],
        children: [
          child("TJ-2", { relations: [blocks("TJ-CHILDBLOCK")] }),
          child("TJ-3", { relations: [relation("related", blockerIssue("TJ-Y"))] }),
        ],
      }),
    ]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-ROOTBLOCK"]);
    expect(parsed.children.map((c) => c.identifier)).toEqual(["TJ-2", "TJ-3"]);
    expect(parsed.children[0]?.blockers.map((b) => b.identifier)).toEqual(["TJ-CHILDBLOCK"]);
    expect(parsed.children[1]?.blockers).toEqual([]);
  });

  it("preserves child order from the payload", () => {
    const parsed = onlyRoot([
      root("TJ-1", { children: [child("TJ-4"), child("TJ-2"), child("TJ-3")] }),
    ]);

    expect(parsed.children.map((c) => c.identifier)).toEqual(["TJ-4", "TJ-2", "TJ-3"]);
  });
});

describe("parseDependencyRoots: blocker done-ness", () => {
  it("marks a `completed` blocker as done", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [blocks("TJ-9", { stateType: "completed" })] }),
    ]);

    expect(parsed.blockers[0]?.done).toBe(true);
  });

  it("marks a `canceled` blocker as done", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [blocks("TJ-9", { stateType: "canceled" })] }),
    ]);

    expect(parsed.blockers[0]?.done).toBe(true);
  });

  it.each(["started", "unstarted", "backlog", "triage"])(
    "does not mark a `%s` blocker as done",
    (stateType) => {
      const parsed = onlyRoot([root("TJ-1", { relations: [blocks("TJ-9", { stateType })] })]);

      expect(parsed.blockers[0]?.done).toBe(false);
    },
  );

  it("does not mark a blocker with no state as done", () => {
    // Absence is not evidence here either: an unknown state is not completion.
    const parsed = onlyRoot([root("TJ-1", { relations: [blocks("TJ-9", { omitState: true })] })]);

    expect(parsed.blockers[0]?.done).toBe(false);
  });

  it("does not mark a blocker with a null state type as done", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("blocks", { identifier: "TJ-9", state: null })] }),
    ]);

    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0]?.done).toBe(false);
  });

  it("resolves done-ness per blocker in a mixed list", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          blocks("TJ-A", { stateType: "completed" }),
          blocks("TJ-B", { stateType: "started" }),
          blocks("TJ-C", { stateType: "canceled" }),
        ],
      }),
    ]);

    expect(parsed.blockers.map((b) => [b.identifier, b.done])).toEqual([
      ["TJ-A", true],
      ["TJ-B", false],
      ["TJ-C", true],
    ]);
  });
});

describe("parseDependencyRoots: blocker scope", () => {
  it("marks a blocker in scope when it carries every required label itself", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [blocks("TJ-9", { labels: [FACTORY, "bug"] })] }),
    ]);

    expect(parsed.blockers[0]?.inScope).toBe(true);
  });

  it("marks a blocker in scope when its parent carries every required label", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          blocks("TJ-9", {
            labels: [],
            parentIdentifier: "TJ-EPIC",
            parentLabels: [FACTORY],
          }),
        ],
      }),
    ]);

    expect(parsed.blockers[0]?.inScope).toBe(true);
  });

  it("marks a blocker out of scope when neither it nor its parent carries the label", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          blocks("TJ-9", {
            labels: ["chore"],
            parentIdentifier: "TJ-EPIC",
            parentLabels: ["chore"],
          }),
        ],
      }),
    ]);

    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("marks a blocker with no labels and no parent out of scope", () => {
    const parsed = onlyRoot([root("TJ-1", { relations: [blocks("TJ-9", { labels: [] })] })]);

    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("requires all labels on ONE side: a split across issue and parent is out of scope", () => {
    // "in scope means the blocker or its parent carries EVERY required label".
    // Unioning the two label sets would wrongly pass this case.
    const parsed = parseDependencyRoots(
      payload([
        root("TJ-1", {
          relations: [
            blocks("TJ-9", {
              labels: [FACTORY],
              parentIdentifier: "TJ-EPIC",
              parentLabels: ["urgent"],
            }),
          ],
        }),
      ]),
      [FACTORY, "urgent"],
    );

    expect(parsed[0]?.blockers[0]?.inScope).toBe(false);
  });

  it("marks a blocker in scope when one side carries all of several required labels", () => {
    const parsed = parseDependencyRoots(
      payload([
        root("TJ-1", {
          relations: [
            blocks("TJ-9", {
              labels: ["unrelated"],
              parentIdentifier: "TJ-EPIC",
              parentLabels: [FACTORY, "urgent", "extra"],
            }),
          ],
        }),
      ]),
      [FACTORY, "urgent"],
    );

    expect(parsed[0]?.blockers[0]?.inScope).toBe(true);
  });

  it("treats every blocker as in scope when no labels are required", () => {
    // `hasAllLabels` is vacuously true for an empty `required`, and the epic
    // spec says the feature is inert when `eligible.labels` is empty.
    const parsed = parseDependencyRoots(
      payload([root("TJ-1", { relations: [blocks("TJ-9", { labels: [] })] })]),
      [],
    );

    expect(parsed[0]?.blockers[0]?.inScope).toBe(true);
  });

  it("does not let a matching label on the blocked root itself put a blocker in scope", () => {
    // Scope is a property of the blocker (or its parent), not of the item it blocks.
    const parsed = onlyRoot([
      root("TJ-1", {
        extra: { labels: { nodes: [{ name: FACTORY }] } },
        relations: [blocks("TJ-9", { labels: ["chore"] })],
      }),
    ]);

    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("applies scope resolution to a child's blockers too", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        children: [
          child("TJ-2", {
            relations: [
              blocks("TJ-A", { labels: [FACTORY] }),
              blocks("TJ-B", { labels: ["chore"] }),
            ],
          }),
        ],
      }),
    ]);

    expect(parsed.children[0]?.blockers.map((b) => [b.identifier, b.inScope])).toEqual([
      ["TJ-A", true],
      ["TJ-B", false],
    ]);
  });
});

describe("parseDependencyRoots: malformed external data is skipped, not thrown on", () => {
  it("returns an empty array for an empty object", () => {
    expect(parseDependencyRoots({}, [FACTORY])).toEqual([]);
  });

  it("returns an empty array when `issues` is null", () => {
    expect(parseDependencyRoots({ issues: null }, [FACTORY])).toEqual([]);
  });

  it("returns an empty array when `issues.nodes` is missing", () => {
    expect(parseDependencyRoots({ issues: {} }, [FACTORY])).toEqual([]);
  });

  it("returns an empty array when `issues.nodes` is not an array", () => {
    expect(parseDependencyRoots({ issues: { nodes: "nope" } }, [FACTORY])).toEqual([]);
    expect(parseDependencyRoots({ issues: { nodes: 42 } }, [FACTORY])).toEqual([]);
    expect(parseDependencyRoots({ issues: { nodes: null } }, [FACTORY])).toEqual([]);
  });

  it("returns an empty array for an empty node list", () => {
    expect(parseDependencyRoots(payload([]), [FACTORY])).toEqual([]);
  });

  it("skips null and non-object root nodes while keeping the good ones", () => {
    const roots = parseDependencyRoots(
      payload([null, root("TJ-1"), undefined, "garbage", 7, root("TJ-2")]),
      [FACTORY],
    );

    expect(roots.map((r) => r.identifier)).toEqual(["TJ-1", "TJ-2"]);
  });

  it("does not throw when a root omits `inverseRelations` and `children`", () => {
    const parsed = onlyRoot([root("TJ-1", { omitRelations: true, omitChildren: true })]);

    expect(parsed.blockers).toEqual([]);
    expect(parsed.children).toEqual([]);
  });

  it("does not throw when `inverseRelations.nodes` is missing or not an array", () => {
    const roots = parseDependencyRoots(
      payload([
        { id: "a", identifier: "TJ-1", title: "A", inverseRelations: {}, children: { nodes: [] } },
        {
          id: "b",
          identifier: "TJ-2",
          title: "B",
          inverseRelations: { nodes: "nope" },
          children: { nodes: [] },
        },
      ]),
      [FACTORY],
    );

    expect(roots.map((r) => r.identifier)).toEqual(["TJ-1", "TJ-2"]);
    expect(roots.every((r) => r.blockers.length === 0)).toBe(true);
  });

  it("skips null and non-object relation nodes without dropping the valid ones", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [null, blocks("TJ-A"), undefined, "garbage", 0, blocks("TJ-B")],
      }),
    ]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-A", "TJ-B"]);
  });

  it("skips a `blocks` relation whose `issue` is missing", () => {
    // There is no identifier to gate on, so it cannot become a BlockerRef.
    const parsed = onlyRoot([root("TJ-1", { relations: [{ type: "blocks" }, blocks("TJ-A")] })]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-A"]);
  });

  it("skips a `blocks` relation whose `issue` is null", () => {
    const parsed = onlyRoot([
      root("TJ-1", { relations: [relation("blocks", null), blocks("TJ-A")] }),
    ]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-A"]);
  });

  it("skips a `blocks` relation whose issue has no identifier", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("blocks", { state: { type: "started" }, labels: { nodes: [] } }),
          blocks("TJ-A"),
        ],
      }),
    ]);

    expect(parsed.blockers.map((b) => b.identifier)).toEqual(["TJ-A"]);
  });

  it("does not throw on malformed label nodes on a blocker", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("blocks", {
            identifier: "TJ-9",
            state: { type: "started" },
            labels: { nodes: [null, "garbage", { name: FACTORY }, {}] },
          }),
        ],
      }),
    ]);

    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0]?.identifier).toBe("TJ-9");
    expect(parsed.blockers[0]?.inScope).toBe(true);
  });

  it("does not throw when `labels` is present but has no nodes array", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("blocks", {
            identifier: "TJ-9",
            state: { type: "started" },
            labels: {},
          }),
        ],
      }),
    ]);

    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("does not throw when a blocker's parent is null", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("blocks", {
            identifier: "TJ-9",
            state: { type: "started" },
            labels: { nodes: [] },
            parent: null,
          }),
        ],
      }),
    ]);

    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("does not throw when a blocker's parent has no labels", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        relations: [
          relation("blocks", {
            identifier: "TJ-9",
            state: { type: "started" },
            labels: { nodes: [] },
            parent: { identifier: "TJ-EPIC" },
          }),
        ],
      }),
    ]);

    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0]?.inScope).toBe(false);
  });

  it("skips null and non-object child nodes", () => {
    const parsed = onlyRoot([
      root("TJ-1", { children: [null, child("TJ-2"), "garbage", child("TJ-3")] }),
    ]);

    expect(parsed.children.map((c) => c.identifier)).toEqual(["TJ-2", "TJ-3"]);
  });

  it("does not throw when `children.nodes` is missing or not an array", () => {
    const roots = parseDependencyRoots(
      payload([
        { id: "a", identifier: "TJ-1", title: "A", children: {}, inverseRelations: { nodes: [] } },
        {
          id: "b",
          identifier: "TJ-2",
          title: "B",
          children: { nodes: 5 },
          inverseRelations: { nodes: [] },
        },
      ]),
      [FACTORY],
    );

    expect(roots.map((r) => r.children.length)).toEqual([0, 0]);
  });

  it("does not throw when `required` contains labels no issue carries", () => {
    const roots = parseDependencyRoots(
      payload([root("TJ-1", { relations: [blocks("TJ-9", { labels: [FACTORY] })] })]),
      ["nobody-has-this"],
    );

    expect(roots[0]?.blockers[0]?.inScope).toBe(false);
  });
});

describe("parseDependencyRoots: root and child field mapping", () => {
  it("carries id, identifier, and title through for each root, in order", () => {
    const roots = parseDependencyRoots(payload([root("TJ-1"), root("TJ-2"), root("TJ-3")]), [
      FACTORY,
    ]);

    expect(roots.map((r) => ({ id: r.id, identifier: r.identifier, title: r.title }))).toEqual([
      { id: "id-TJ-1", identifier: "TJ-1", title: "Title TJ-1" },
      { id: "id-TJ-2", identifier: "TJ-2", title: "Title TJ-2" },
      { id: "id-TJ-3", identifier: "TJ-3", title: "Title TJ-3" },
    ]);
  });

  it("carries optional url and description through when present", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        extra: { url: "https://linear.app/x/TJ-1", description: "why" },
        children: [
          child("TJ-2", {
            extra: { url: "https://linear.app/x/TJ-2", description: "child why" },
          }),
        ],
      }),
    ]);

    expect(parsed.url).toBe("https://linear.app/x/TJ-1");
    expect(parsed.description).toBe("why");
    expect(parsed.children[0]?.url).toBe("https://linear.app/x/TJ-2");
    expect(parsed.children[0]?.description).toBe("child why");
  });

  it("distinguishes an unassigned child (null) from an absent assignee field (undefined)", () => {
    // The facade is explicit: "`null` when unassigned, `undefined` when the
    // field was absent from the payload."
    const parsed = onlyRoot([
      root("TJ-1", {
        children: [
          child("TJ-2", { extra: { assignee: null } }),
          child("TJ-3"),
          child("TJ-4", { extra: { assignee: { id: "u1", email: "a@b.co" } } }),
        ],
      }),
    ]);

    const [unassigned, absent, assigned] = parsed.children;
    expect(unassigned?.assigneeId).toBeNull();
    expect(absent?.assigneeId).toBeUndefined();
    expect(assigned?.assigneeId).toBe("u1");
    expect(assigned?.assigneeEmail).toBe("a@b.co");
  });

  it("carries a child's state name and type through", () => {
    const parsed = onlyRoot([
      root("TJ-1", {
        children: [child("TJ-2", { extra: { state: { name: "Todo", type: "unstarted" } } })],
      }),
    ]);

    expect(parsed.children[0]?.stateName).toBe("Todo");
    expect(parsed.children[0]?.stateType).toBe("unstarted");
  });
});

// Property tests for `parseDependencyRoots`.
//
// Oracle: specs/linear-query-validity.spec.md (the request's `specText`) plus
// specs/epic-dependencies.spec.md, which it defers to for unchanged blocker
// behavior, plus the exported type facade. Written without reading the
// implementation.
//
// Spec claims encoded here:
//   - "A blocker is the other side of a `blocks` relation, and only that."
//   - "A relation of any other type (`related`, `duplicate`, or a type Linear
//     adds later) is not a blocker and must not delay an item."
//   - "A relation node that does not say what type it is, is not a blocker."
//   - "`completed` and `canceled` are done."
//   - "in scope means the blocker or its parent carries every required label"
//     and "When `eligible.labels` is empty, nothing is out of scope".
//   - "Malformed nodes are skipped rather than thrown on: this is external data."

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseDependencyRoots } from "../../src/source/dependencies.js";

const RUNS = { numRuns: 100 } as const;

/* -------------------------------------------------------------------------- */
/* Oracle helpers (derived from the spec, never from the implementation)       */
/* -------------------------------------------------------------------------- */

const DONE_STATE_TYPES = ["completed", "canceled"];

/** Spec: in scope when every required label is present (vacuous when empty). */
function carriesAll(labels: string[], required: string[]): boolean {
  return required.every((name) => labels.includes(name));
}

interface BlockerSpec {
  identifier: string;
  stateType: string;
  labels: string[];
  parent: { identifier: string; labels: string[] } | null;
}

/** The BlockerRef the spec says a well-formed `blocks` relation must produce. */
function expectedBlocker(spec: BlockerSpec, required: string[]) {
  return {
    identifier: spec.identifier,
    done: DONE_STATE_TYPES.includes(spec.stateType),
    inScope:
      carriesAll(spec.labels, required) ||
      (spec.parent !== null && carriesAll(spec.parent.labels, required)),
  };
}

/* -------------------------------------------------------------------------- */
/* Payload builders                                                           */
/* -------------------------------------------------------------------------- */

function labelConnection(names: string[]) {
  return { nodes: names.map((name) => ({ name })) };
}

function relationIssue(spec: BlockerSpec) {
  return {
    identifier: spec.identifier,
    state: { name: spec.stateType, type: spec.stateType },
    labels: labelConnection(spec.labels),
    parent:
      spec.parent === null
        ? null
        : {
            identifier: spec.parent.identifier,
            labels: labelConnection(spec.parent.labels),
          },
  };
}

/** A well-formed `blocks` relation node. */
function blocksNode(spec: BlockerSpec) {
  return { type: "blocks", issue: relationIssue(spec) };
}

function rootNode(identifier: string, relations: unknown[], children: unknown[] = []) {
  return {
    id: `id-${identifier}`,
    identifier,
    title: `Title ${identifier}`,
    url: `https://linear.app/x/issue/${identifier}`,
    description: `Description ${identifier}`,
    inverseRelations: { nodes: relations },
    children: { nodes: children },
  };
}

function childNode(identifier: string, relations: unknown[]) {
  return {
    id: `id-${identifier}`,
    identifier,
    title: `Title ${identifier}`,
    url: `https://linear.app/x/issue/${identifier}`,
    description: `Description ${identifier}`,
    state: { name: "Todo", type: "unstarted" },
    assignee: null,
    inverseRelations: { nodes: relations },
  };
}

function payload(nodes: unknown[]) {
  return { issues: { nodes } };
}

/** Parse a single root carrying `relations`, and return its blockers. */
function blockersOf(relations: unknown[], required: string[]) {
  const roots = parseDependencyRoots(payload([rootNode("TJ-1", relations)]), required);
  expect(roots).toHaveLength(1);
  const [root] = roots;
  if (root === undefined) throw new Error("expected exactly one parsed root");
  return root.blockers;
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                 */
/* -------------------------------------------------------------------------- */

const LABEL_POOL = ["factory", "ghostrail", "bug", "chore", "epic"];

const labelsArb = fc.uniqueArray(fc.constantFrom(...LABEL_POOL), { maxLength: 4 });
const requiredArb = fc.uniqueArray(fc.constantFrom(...LABEL_POOL), { maxLength: 3 });

const stateTypeArb = fc.constantFrom(
  "completed",
  "canceled",
  "started",
  "unstarted",
  "backlog",
  "triage",
);

const identifierArb = fc
  .tuple(fc.constantFrom("TJ", "ENG", "OPS"), fc.integer({ min: 100, max: 9999 }))
  .map(([prefix, n]) => `${prefix}-${n}`);

const blockerSpecArb = fc.record({
  identifier: identifierArb,
  stateType: stateTypeArb,
  labels: labelsArb,
  parent: fc.option(fc.record({ identifier: identifierArb, labels: labelsArb }), {
    nil: null,
  }),
});

/** Relation types that are unambiguously not `blocks`. */
const otherRelationTypeArb = fc.constantFrom(
  "related",
  "duplicate",
  "similar",
  "blocked_by",
  "some_future_linear_type",
);

/** Looks like `blocks` but is not exactly `blocks`. */
const nearMissTypeArb = fc.constantFrom(
  "Blocks",
  "BLOCKS",
  "blocks ",
  " blocks",
  "block",
  "blocking",
);

/** Anything the spec says must not become a blocker. */
const nonBlockerNodeArb = fc.oneof(
  // A relation of another type, otherwise perfectly well formed.
  fc
    .tuple(otherRelationTypeArb, blockerSpecArb)
    .map(([type, spec]) => ({ type, issue: relationIssue(spec) })),
  // A relation node that does not say what type it is.
  blockerSpecArb.map((spec) => ({ issue: relationIssue(spec) })),
  blockerSpecArb.map((spec) => ({ type: null, issue: relationIssue(spec) })),
  blockerSpecArb.map((spec) => ({ type: undefined, issue: relationIssue(spec) })),
  // Malformed junk: skipped, not thrown on.
  fc.constant(null),
  fc.constant(undefined),
  fc.string(),
  fc.integer(),
  fc
    .anything()
    .filter(
      (v) =>
        !(typeof v === "object" && v !== null && (v as Record<string, unknown>).type === "blocks"),
    ),
);

/** Interleave `blocks` nodes with non-blocker nodes, keeping the blocks order. */
const interleavedArb = fc
  .record({
    blocks: fc.uniqueArray(blockerSpecArb, {
      selector: (s) => s.identifier,
      maxLength: 6,
    }),
    noise: fc.array(nonBlockerNodeArb, { maxLength: 6 }),
  })
  .chain(({ blocks, noise }) =>
    fc.array(fc.nat(), { minLength: noise.length, maxLength: noise.length }).map((positions) => {
      const mixed: unknown[] = blocks.map(blocksNode);
      noise.forEach((node, i) => {
        mixed.splice((positions[i] ?? 0) % (mixed.length + 1), 0, node);
      });
      return { blocks, noise, mixed };
    }),
  );

/* -------------------------------------------------------------------------- */
/* Properties                                                                  */
/* -------------------------------------------------------------------------- */

describe("parseDependencyRoots: blockers come from `blocks` relations only", () => {
  it("parses exactly one blocker per well-formed `blocks` node", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ blocks, mixed }, required) => {
        expect(blockersOf(mixed, required)).toHaveLength(blocks.length);
      }),
      RUNS,
    );
  });

  it("ignores non-`blocks` nodes wherever they are inserted", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ blocks, mixed }, required) => {
        const withNoise = blockersOf(mixed, required);
        const withoutNoise = blockersOf(blocks.map(blocksNode), required);
        expect(withNoise).toEqual(withoutNoise);
      }),
      RUNS,
    );
  });

  it("preserves the relative order of the `blocks` nodes", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ blocks, mixed }, required) => {
        expect(blockersOf(mixed, required).map((b) => b.identifier)).toEqual(
          blocks.map((s) => s.identifier),
        );
      }),
      RUNS,
    );
  });

  it("produces no blockers at all when no relation has type `blocks`", () => {
    fc.assert(
      fc.property(fc.array(nonBlockerNodeArb, { maxLength: 8 }), requiredArb, (nodes, required) => {
        expect(blockersOf(nodes, required)).toEqual([]);
      }),
      RUNS,
    );
  });

  it("does not treat a type that merely resembles `blocks` as a blocker", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(nearMissTypeArb, blockerSpecArb), { maxLength: 5 }),
        requiredArb,
        (pairs, required) => {
          const nodes = pairs.map(([type, spec]) => ({
            type,
            issue: relationIssue(spec),
          }));
          expect(blockersOf(nodes, required)).toEqual([]);
        },
      ),
      RUNS,
    );
  });

  it("skips a `blocks` node whose issue is missing or unidentified", () => {
    const brokenArb = fc.oneof(
      fc.constant({ type: "blocks" }),
      fc.constant({ type: "blocks", issue: null }),
      fc.constant({ type: "blocks", issue: {} }),
      blockerSpecArb.map((spec) => {
        const { identifier: _dropped, ...issue } = relationIssue(spec) as Record<string, unknown>;
        return { type: "blocks", issue };
      }),
      blockerSpecArb.map((spec) => ({
        type: "blocks",
        issue: { ...relationIssue(spec), identifier: null },
      })),
    );
    fc.assert(
      fc.property(fc.array(brokenArb, { maxLength: 5 }), requiredArb, (nodes, required) => {
        expect(blockersOf(nodes, required)).toEqual([]);
      }),
      RUNS,
    );
  });
});

describe("parseDependencyRoots: done-ness and scope", () => {
  it("marks a blocker done exactly when its state type is completed or canceled", () => {
    fc.assert(
      fc.property(fc.array(blockerSpecArb, { maxLength: 6 }), requiredArb, (specs, required) => {
        const blockers = blockersOf(specs.map(blocksNode), required);
        expect(blockers.map((b) => b.done)).toEqual(
          specs.map((s) => DONE_STATE_TYPES.includes(s.stateType)),
        );
      }),
      RUNS,
    );
  });

  it("marks a blocker in scope exactly when it or its parent carries every required label", () => {
    fc.assert(
      fc.property(fc.array(blockerSpecArb, { maxLength: 6 }), requiredArb, (specs, required) => {
        const blockers = blockersOf(specs.map(blocksNode), required);
        expect(blockers.map((b) => b.inScope)).toEqual(
          specs.map((s) => expectedBlocker(s, required).inScope),
        );
      }),
      RUNS,
    );
  });

  it("treats every blocker as in scope when `required` is empty", () => {
    fc.assert(
      fc.property(fc.array(blockerSpecArb, { maxLength: 6 }), (specs) => {
        const blockers = blockersOf(specs.map(blocksNode), []);
        expect(blockers.map((b) => b.inScope)).toEqual(specs.map(() => true));
      }),
      RUNS,
    );
  });

  it("produces the full BlockerRef the spec describes, per `blocks` node", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ blocks, mixed }, required) => {
        expect(blockersOf(mixed, required)).toEqual(
          blocks.map((s) => expectedBlocker(s, required)),
        );
      }),
      RUNS,
    );
  });

  it("keeps scope decided by the blocker's own labels independent of a missing parent", () => {
    fc.assert(
      fc.property(blockerSpecArb, requiredArb, (spec, required) => {
        const withoutParent: BlockerSpec = { ...spec, parent: null };
        const [blocker] = blockersOf([blocksNode(withoutParent)], required);
        expect(blocker?.inScope).toBe(carriesAll(spec.labels, required));
      }),
      RUNS,
    );
  });
});

describe("parseDependencyRoots: children carry the same blocker rules", () => {
  it("applies the `blocks`-only rule to each child's relations", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ blocks, mixed }, required) => {
        const roots = parseDependencyRoots(
          payload([rootNode("TJ-1", [], [childNode("TJ-2", mixed)])]),
          required,
        );
        expect(roots).toHaveLength(1);
        expect(roots[0]?.children).toHaveLength(1);
        expect(roots[0]?.children[0]?.blockers).toEqual(
          blocks.map((s) => expectedBlocker(s, required)),
        );
      }),
      RUNS,
    );
  });

  it("keeps every well-formed child, in payload order", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(identifierArb, { maxLength: 5 }),
        requiredArb,
        (identifiers, required) => {
          const children = identifiers.map((id) => childNode(id, []));
          const roots = parseDependencyRoots(payload([rootNode("TJ-1", [], children)]), required);
          expect(roots[0]?.children.map((c) => c.identifier)).toEqual(identifiers);
        },
      ),
      RUNS,
    );
  });
});

describe("parseDependencyRoots: roots", () => {
  it("keeps every well-formed root, in payload order, with its identity intact", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(identifierArb, { maxLength: 5 }),
        requiredArb,
        (identifiers, required) => {
          const roots = parseDependencyRoots(
            payload(identifiers.map((id) => rootNode(id, []))),
            required,
          );
          expect(roots.map((r) => r.identifier)).toEqual(identifiers);
          for (const root of roots) {
            expect(root.id).toBe(`id-${root.identifier}`);
            expect(root.title).toBe(`Title ${root.identifier}`);
            expect(root.blockers).toEqual([]);
            expect(root.children).toEqual([]);
          }
        },
      ),
      RUNS,
    );
  });
});

describe("parseDependencyRoots: external data is skipped, not thrown on", () => {
  const junkPayloadArb = fc.oneof(
    fc.constant({}),
    fc.record({ issues: fc.anything() }),
    fc.record({ issues: fc.record({ nodes: fc.anything() }) }),
    fc.record({ issues: fc.record({ nodes: fc.array(fc.anything(), { maxLength: 5 }) }) }),
    fc.dictionary(fc.string(), fc.anything(), { maxKeys: 4 }),
    // Well-formed roots with fields hollowed out.
    fc
      .array(
        fc.record({
          id: fc.oneof(fc.string(), fc.constant(undefined), fc.constant(null), fc.integer()),
          identifier: fc.oneof(
            fc.string(),
            fc.constant(undefined),
            fc.constant(null),
            fc.integer(),
          ),
          title: fc.oneof(fc.string(), fc.constant(undefined), fc.constant(null)),
          inverseRelations: fc.oneof(fc.anything(), fc.record({ nodes: fc.anything() })),
          children: fc.oneof(fc.anything(), fc.record({ nodes: fc.anything() })),
        }),
        { maxLength: 4 },
      )
      .map((nodes) => payload(nodes)),
  );

  it("never throws, and always returns well-shaped roots", () => {
    fc.assert(
      fc.property(junkPayloadArb, requiredArb, (data, required) => {
        const roots = parseDependencyRoots(data as Record<string, unknown>, required);
        expect(Array.isArray(roots)).toBe(true);
        for (const root of roots) {
          expect(typeof root.identifier).toBe("string");
          expect(Array.isArray(root.blockers)).toBe(true);
          expect(Array.isArray(root.children)).toBe(true);
          for (const blocker of root.blockers) {
            expect(typeof blocker.identifier).toBe("string");
            expect(typeof blocker.done).toBe("boolean");
            expect(typeof blocker.inScope).toBe("boolean");
          }
          for (const child of root.children) {
            expect(typeof child.identifier).toBe("string");
            expect(Array.isArray(child.blockers)).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it("still parses the well-formed roots around a malformed one", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(identifierArb, { minLength: 1, maxLength: 4 }),
        fc.array(fc.oneof(fc.constant(null), fc.constant({}), fc.string(), fc.integer()), {
          maxLength: 3,
        }),
        fc.array(fc.nat(), { maxLength: 3 }),
        requiredArb,
        (identifiers, junk, positions, required) => {
          const nodes: unknown[] = identifiers.map((id) => rootNode(id, []));
          junk.forEach((j, i) => {
            nodes.splice((positions[i] ?? 0) % (nodes.length + 1), 0, j);
          });
          const roots = parseDependencyRoots(payload(nodes), required);
          expect(roots.map((r) => r.identifier)).toEqual(identifiers);
        },
      ),
      RUNS,
    );
  });

  it("does not mutate the payload it was given", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ mixed }, required) => {
        const data = payload([rootNode("TJ-1", mixed, [childNode("TJ-2", mixed)])]);
        const before = JSON.stringify(data);
        parseDependencyRoots(data, required);
        expect(JSON.stringify(data)).toBe(before);
      }),
      RUNS,
    );
  });

  it("is deterministic: the same payload parses the same way twice", () => {
    fc.assert(
      fc.property(interleavedArb, requiredArb, ({ mixed }, required) => {
        const data = payload([rootNode("TJ-1", mixed, [childNode("TJ-2", mixed)])]);
        expect(parseDependencyRoots(data, required)).toEqual(parseDependencyRoots(data, required));
      }),
      RUNS,
    );
  });
});

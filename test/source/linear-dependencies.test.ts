import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import { LinearSource } from "../../src/source/linear.js";
import type { LinearRequester } from "../../src/source/linear.js";

/**
 * Oracle: `specs/epic-dependencies.spec.md` ("Epics and dependencies", TJ-1638).
 * A FAKE requester dispatches on the GraphQL operation-name substring in the
 * query text and returns canned payloads, recording every call so assertions
 * can check both the returned `WorkItem[]` and the side effects `listEligible`
 * performs on an item it decides not to return.
 */

interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
}

const OP_NAMES = [
  "Bootstrap",
  "EligibleIssues",
  "IssueClaimState",
  "IssueHistory",
  "IssueUpdate",
  "CommentCreate",
] as const;

function opNameOf(query: string): string {
  for (const name of OP_NAMES) {
    if (query.includes(name)) return name;
  }
  return "Unknown";
}

function makeFakeRequester(eligibleNodes: unknown[]): {
  requester: LinearRequester;
  calls: RecordedCall[];
  ops: () => string[];
  callsFor: (op: string) => RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const requester: LinearRequester = async (query, variables) => {
    calls.push({ query, variables });
    switch (opNameOf(query)) {
      case "EligibleIssues":
        return { issues: { nodes: eligibleNodes } };
      case "Bootstrap":
        return {
          viewer: { id: "bot-1" },
          teams: { nodes: [{ id: "team-1" }] },
          workflowStates: { nodes: [{ id: "s-inprog", name: "In Progress" }] },
        };
      case "IssueClaimState":
        return {
          issue: {
            id: variables.id,
            state: { id: "s-todo", name: "Todo" },
            assignee: null,
          },
        };
      case "IssueHistory":
        return { issue: { history: { nodes: [] } } };
      case "IssueUpdate":
        return { issueUpdate: { success: true } };
      case "CommentCreate":
        return { commentCreate: { success: true } };
      default:
        throw new Error(`unexpected operation in query: ${query}`);
    }
  };
  return {
    requester,
    calls,
    ops: () => calls.map((c) => opNameOf(c.query)),
    callsFor: (op) => calls.filter((c) => opNameOf(c.query) === op),
  };
}

function epicNode(children: unknown[]): Record<string, unknown> {
  return {
    id: "u-epic",
    identifier: "TJ-100",
    title: "Epic",
    children: { nodes: children },
  };
}

function childNode(opts: {
  identifier: string;
  blockers?: unknown[];
}): Record<string, unknown> {
  return {
    id: `u-${opts.identifier}`,
    identifier: opts.identifier,
    title: `Child ${opts.identifier}`,
    state: { name: "Todo", type: "unstarted" },
    assignee: null,
    inverseRelations: { nodes: opts.blockers ?? [] },
  };
}

function blocker(opts: {
  identifier: string;
  stateType: string;
  labels?: string[];
  parentLabels?: string[];
  /** Defaults to `blocks`, the only relation type that blocks anything. */
  type?: string;
}): Record<string, unknown> {
  return {
    type: opts.type ?? "blocks",
    issue: {
      identifier: opts.identifier,
      state: { type: opts.stateType },
      labels: { nodes: (opts.labels ?? []).map((name) => ({ name })) },
      ...(opts.parentLabels === undefined
        ? {}
        : { parent: { labels: { nodes: opts.parentLabels.map((name) => ({ name })) } } }),
    },
  };
}

const eligible: EligibleFilter = { labels: ["factory"] };

describe("LinearSource.listEligible: epics and dependencies", () => {
  it("returns a ready child of an epic, never the epic itself", async () => {
    const fake = makeFakeRequester([epicNode([childNode({ identifier: "TJ-101" })])]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    const items = await source.listEligible();

    expect(items).toEqual([{ id: "TJ-101", title: "Child TJ-101" }]);
  });

  it("withholds a child blocked by an incomplete in-scope sibling, without flagging it", async () => {
    const fake = makeFakeRequester([
      epicNode([
        childNode({ identifier: "TJ-101" }),
        childNode({
          identifier: "TJ-102",
          blockers: [
            blocker({ identifier: "TJ-101", stateType: "unstarted", parentLabels: ["factory"] }),
          ],
        }),
      ]),
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    const items = await source.listEligible();

    expect(items.map((i) => i.id)).toEqual(["TJ-101"]);
    // No claim/comment/reassign for the withheld item: it just waits.
    expect(fake.callsFor("CommentCreate")).toHaveLength(0);
  });

  it("returns a child once its blocker is done", async () => {
    const fake = makeFakeRequester([
      epicNode([
        childNode({
          identifier: "TJ-102",
          blockers: [
            blocker({ identifier: "TJ-101", stateType: "completed", parentLabels: ["factory"] }),
          ],
        }),
      ]),
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    const items = await source.listEligible();

    expect(items.map((i) => i.id)).toEqual(["TJ-102"]);
  });

  it("flags a child blocked by an out-of-scope dependency: claims it, comments naming the blocker, reassigns, and omits it", async () => {
    const fake = makeFakeRequester([
      epicNode([
        childNode({
          identifier: "TJ-101",
          blockers: [
            blocker({ identifier: "OTHER-5", stateType: "started", labels: ["unrelated"] }),
          ],
        }),
      ]),
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    const items = await source.listEligible();

    expect(items).toEqual([]);

    const updates = fake.callsFor("IssueUpdate");
    // First IssueUpdate is the claim (assign to bot + move to in-progress).
    const claimInput = updates[0]?.variables.input as Record<string, unknown>;
    expect(updates[0]?.variables.id).toBe("u-TJ-101");
    expect(claimInput.assigneeId).toBe("bot-1");
    expect(claimInput.stateId).toBe("s-inprog");

    const comment = fake.callsFor("CommentCreate")[0];
    expect(comment?.variables.input).toMatchObject({ issueId: "u-TJ-101" });
    const body = (comment?.variables.input as Record<string, unknown>).body as string;
    expect(body).toContain("OTHER-5");
    expect(body).toContain("outside the factory's scope");

    // Last IssueUpdate is the reassignment (no prior assignee found -> unassign).
    const lastUpdate = updates[updates.length - 1]?.variables.input as Record<string, unknown>;
    expect(lastUpdate.assigneeId).toBeNull();
  });

  it("treats an in-scope sibling blocker (via the epic's own label) as in scope, not an error", async () => {
    const fake = makeFakeRequester([
      epicNode([
        childNode({ identifier: "TJ-101" }),
        childNode({
          identifier: "TJ-102",
          blockers: [
            blocker({ identifier: "TJ-101", stateType: "unstarted", parentLabels: ["factory"] }),
          ],
        }),
      ]),
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    await source.listEligible();

    expect(fake.callsFor("CommentCreate")).toHaveLength(0);
  });

  it("a childless, directly-tagged issue with no blockers behaves exactly as before", async () => {
    const fake = makeFakeRequester([
      { id: "u-1", identifier: "TJ-1", title: "Atomic fix", url: "https://x/TJ-1" },
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible });

    const items = await source.listEligible();

    expect(items).toEqual([{ id: "TJ-1", title: "Atomic fix", url: "https://x/TJ-1" }]);
  });
});

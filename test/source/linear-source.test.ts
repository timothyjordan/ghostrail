import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import type { WorkItem } from "../../src/loop/ports.js";
import { LinearSource } from "../../src/source/linear.js";
import type { LinearRequester } from "../../src/source/linear.js";

/**
 * These tests derive their oracle from the spec of the Linear adapter, not from
 * its implementation. A FAKE requester dispatches on the GraphQL operation name
 * found in the query text and returns canned payloads, recording each call so we
 * can assert on the operations issued and the variables passed.
 */

interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
}

interface FakeOptions {
  /** Nodes returned by EligibleIssues. */
  eligibleNodes?: Array<{ id: string; identifier: string; title: string; url?: string }>;
  /** Nodes returned by IssueHistory (issue.history.nodes). */
  historyNodes?: Array<{
    createdAt: string;
    fromAssignee: { id: string } | null;
    toAssignee: { id: string } | null;
  }>;
  /** Viewer id for the Bootstrap payload. */
  viewerId?: string;
  /** Workflow states for the Bootstrap payload. */
  states?: Array<{ id: string; name: string }>;
  /** State/assignee returned by IssueClaimState. Defaults to unassigned Todo. Pass null for missing issue. */
  claimState?: {
    state: { id: string; name: string } | null;
    assignee: { id: string; email?: string | null } | null;
  } | null;
  /** Optional state/assignee to install after IssueUpdate (simulates a concurrent overwrite). */
  postUpdateClaimState?: {
    state: { id: string; name: string } | null;
    assignee: { id: string; email?: string | null } | null;
  } | null;
}

function makeFakeRequester(opts: FakeOptions = {}): {
  requester: LinearRequester;
  calls: RecordedCall[];
  /** Operation names in the order they were issued. */
  ops: () => string[];
  callFor: (op: string) => RecordedCall | undefined;
} {
  const calls: RecordedCall[] = [];
  const viewerId = opts.viewerId ?? "bot-1";
  const states = opts.states ?? [
    { id: "s-inprog", name: "In Progress" },
    { id: "s-todo", name: "Todo" },
  ];
  const eligibleNodes = opts.eligibleNodes ?? [];
  const historyNodes = opts.historyNodes ?? [];
  let currentClaimState: {
    state: { id: string; name: string } | null;
    assignee: { id: string; email?: string | null } | null;
  } | null =
    opts.claimState === undefined
      ? { state: { id: "s-todo", name: "Todo" }, assignee: null }
      : opts.claimState === null
        ? null
        : { state: opts.claimState.state, assignee: opts.claimState.assignee };

  const opNameOf = (query: string): string => {
    for (const name of [
      "EligibleIssues",
      "Bootstrap",
      "IssueClaimState",
      "IssueUpdate",
      "CommentCreate",
      "IssueHistory",
    ]) {
      if (query.includes(name)) return name;
    }
    return "Unknown";
  };

  const requester: LinearRequester = async (query, variables) => {
    calls.push({ query, variables });
    const op = opNameOf(query);
    switch (op) {
      case "EligibleIssues":
        return { issues: { nodes: eligibleNodes } };
      case "Bootstrap":
        return { viewer: { id: viewerId }, workflowStates: { nodes: states } };
      case "IssueClaimState":
        if (currentClaimState === null) {
          return { issue: null };
        }
        return {
          issue: {
            id: variables.id,
            state: currentClaimState.state,
            assignee: currentClaimState.assignee,
          },
        };
      case "IssueUpdate": {
        if (opts.postUpdateClaimState !== undefined) {
          currentClaimState =
            opts.postUpdateClaimState === null
              ? null
              : {
                  state: opts.postUpdateClaimState.state,
                  assignee: opts.postUpdateClaimState.assignee,
                };
        } else if (currentClaimState !== null) {
          const input = (variables.input ?? {}) as { stateId?: unknown; assigneeId?: unknown };
          if (typeof input.stateId === "string") {
            const matched = states.find((s) => s.id === input.stateId);
            currentClaimState.state = matched ?? { id: input.stateId, name: "" };
          }
          if ("assigneeId" in input) {
            currentClaimState.assignee =
              typeof input.assigneeId === "string" ? { id: input.assigneeId } : null;
          }
        }
        return { issueUpdate: { success: true } };
      }
      case "CommentCreate":
        return { commentCreate: { success: true } };
      case "IssueHistory":
        return { issue: { history: { nodes: historyNodes } } };
      default:
        throw new Error(`unexpected operation in query: ${query}`);
    }
  };

  return {
    requester,
    calls,
    ops: () => calls.map((c) => opNameOf(c.query)),
    callFor: (op) => calls.find((c) => opNameOf(c.query) === op),
  };
}

const baseEligible: EligibleFilter = { labels: [] };

describe("LinearSource.listEligible", () => {
  it("maps EligibleIssues nodes to WorkItem[] keyed by identifier and decouples GraphQL page size from maxItems", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-a", identifier: "TJ-12", title: "Do a thing", url: "https://x/TJ-12" },
        { id: "uuid-b", identifier: "TJ-13", title: "Do another", url: "https://x/TJ-13" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: baseEligible,
      maxItems: 7,
    });

    const items = await source.listEligible();

    expect(items).toEqual([
      { id: "TJ-12", title: "Do a thing", url: "https://x/TJ-12" },
      { id: "TJ-13", title: "Do another", url: "https://x/TJ-13" },
    ]);

    const call = fake.callFor("EligibleIssues");
    expect(call).toBeDefined();
    // 7 * 5 = 35, floored at 50 so client-side filtering does not starve later items.
    expect(call?.variables.first).toBe(50);
  });

  it("scales GraphQL page size with maxItems and caps at 100", async () => {
    const fakeMid = makeFakeRequester({ eligibleNodes: [] });
    const midSource = new LinearSource(fakeMid.requester, {
      team: "TJ",
      eligible: baseEligible,
      maxItems: 15,
    });
    await midSource.listEligible();
    expect(fakeMid.callFor("EligibleIssues")?.variables.first).toBe(75);

    const fakeDefault = makeFakeRequester({ eligibleNodes: [] });
    const defaultSource = new LinearSource(fakeDefault.requester, {
      team: "TJ",
      eligible: baseEligible,
    });
    await defaultSource.listEligible();
    expect(fakeDefault.callFor("EligibleIssues")?.variables.first).toBe(100);

    const fakeLarge = makeFakeRequester({ eligibleNodes: [] });
    const largeSource = new LinearSource(fakeLarge.requester, {
      team: "TJ",
      eligible: baseEligible,
      maxItems: 150,
    });
    await largeSource.listEligible();
    expect(fakeLarge.callFor("EligibleIssues")?.variables.first).toBe(150);
  });

  it("issues Bootstrap before EligibleIssues when assignee is 'me'", async () => {
    const fake = makeFakeRequester({ eligibleNodes: [] });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
    });

    await source.listEligible();

    const ops = fake.ops();
    const bootstrapIdx = ops.indexOf("Bootstrap");
    const eligibleIdx = ops.indexOf("EligibleIssues");
    expect(bootstrapIdx).toBeGreaterThanOrEqual(0);
    expect(eligibleIdx).toBeGreaterThanOrEqual(0);
    expect(bootstrapIdx).toBeLessThan(eligibleIdx);
  });

  it("does not need a Bootstrap for listing when assignee is not 'me'", async () => {
    const fake = makeFakeRequester({ eligibleNodes: [] });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "unassigned" },
    });

    await source.listEligible();

    expect(fake.ops()).not.toContain("Bootstrap");
    expect(fake.ops()).toContain("EligibleIssues");
  });

  it("returns an empty list without issuing requests when maxItems <= 0", async () => {
    const fakeZero = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t" }],
    });
    const zeroSource = new LinearSource(fakeZero.requester, {
      team: "TJ",
      eligible: baseEligible,
      maxItems: 0,
    });

    await expect(zeroSource.listEligible()).resolves.toEqual([]);
    expect(fakeZero.ops()).toEqual([]);

    const fakeNeg = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t" }],
    });
    const negSource = new LinearSource(fakeNeg.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
      maxItems: -3,
    });

    await expect(negSource.listEligible()).resolves.toEqual([]);
    expect(fakeNeg.ops()).toEqual([]);
  });
});

describe("LinearSource.claim", () => {
  it("issues IssueUpdate for the uuid, assigning the viewer and the in-progress state, and returns true", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(true);

    const update = fake.callFor("IssueUpdate");
    expect(update).toBeDefined();
    expect(update?.variables.id).toBe("uuid-a");
    const input = update?.variables.input as Record<string, unknown>;
    expect(input.assigneeId).toBe("bot-1");
    expect(input.stateId).toBe("s-inprog");
  });

  it("honors a custom inProgressState when resolving the state id", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [
        { id: "s-doing", name: "Doing" },
        { id: "s-todo", name: "Todo" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: baseEligible,
      inProgressState: "Doing",
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.claim(item);

    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input.stateId).toBe("s-doing");
  });

  it("returns false without updating when the issue is already in inProgressState", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-inprog", name: "In Progress" }, assignee: { id: "bot-1" } },
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.callFor("IssueClaimState")).toBeDefined();
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("returns false without updating in unassigned mode when another user already holds the issue", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "other-user" } },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "unassigned" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("returns false without updating in unassigned mode when already assigned to the viewer", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "bot-1" } },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "unassigned" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("claims a Todo issue assigned to the viewer when eligible.assignee names the bot email, then rejects double-claim", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: {
        state: { id: "s-todo", name: "Todo" },
        assignee: { id: "bot-1", email: "bot@acme.com" },
      },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "bot@acme.com" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(true);
    expect(fake.callFor("IssueUpdate")).toBeDefined();
    expect(await source.claim(item)).toBe(false);
  });

  it("returns false without updating in 'me' mode when reassigned to a human before claim", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "human-1" } },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("returns false without updating in 'me' mode when unassigned before claim", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: null },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("claims a Todo issue still assigned to the viewer in 'me' mode", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "bot-1" } },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(true);
    expect(fake.callFor("IssueUpdate")).toBeDefined();
  });

  it("returns false without updating in explicit-email mode when reassigned away before claim", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: {
        state: { id: "s-todo", name: "Todo" },
        assignee: { id: "human-1", email: "human@acme.com" },
      },
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "bot@acme.com" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("enforces the configured user id in explicit-id mode before claiming", async () => {
    const matchingFake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "bot-1" } },
    });
    const matchingSource = new LinearSource(matchingFake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "bot-1" },
    });
    const matchingItem = (await matchingSource.listEligible())[0] as WorkItem;
    expect(await matchingSource.claim(matchingItem)).toBe(true);
    expect(matchingFake.callFor("IssueUpdate")).toBeDefined();

    const reassignedFake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-b", identifier: "TJ-13", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "human-1" } },
    });
    const reassignedSource = new LinearSource(reassignedFake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "bot-1" },
    });
    const reassignedItem = (await reassignedSource.listEligible())[0] as WorkItem;
    expect(await reassignedSource.claim(reassignedItem)).toBe(false);
    expect(reassignedFake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("claims a Todo issue assigned to the viewer when eligible.assignee is omitted", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: { state: { id: "s-todo", name: "Todo" }, assignee: { id: "bot-1" } },
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    expect(await source.claim(item)).toBe(true);
    expect(fake.callFor("IssueUpdate")).toBeDefined();
  });

  it("returns false without updating when IssueClaimState returns null", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      claimState: null,
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("returns false when another actor overwrites the assignee after IssueUpdate", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      postUpdateClaimState: {
        state: { id: "s-inprog", name: "In Progress" },
        assignee: { id: "other-worker" },
      },
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.ops().filter((op) => op === "IssueClaimState")).toHaveLength(2);
    expect(fake.callFor("IssueUpdate")).toBeDefined();
  });

  it("returns false when another actor overwrites the state after IssueUpdate", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      postUpdateClaimState: {
        state: { id: "s-todo", name: "Todo" },
        assignee: { id: "bot-1" },
      },
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    const ok = await source.claim(item);

    expect(ok).toBe(false);
    expect(fake.ops().filter((op) => op === "IssueClaimState")).toHaveLength(2);
  });
});

describe("LinearSource.comment", () => {
  it("issues CommentCreate with input { issueId: uuid, body }", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.comment(item, "hello world");

    const create = fake.callFor("CommentCreate");
    expect(create).toBeDefined();
    const input = create?.variables.input as Record<string, unknown>;
    expect(input.issueId).toBe("uuid-a");
    // The body carries the human text plus the ghostrail marker, so the respond
    // pass never treats the bot's own comment as feedback.
    expect(input.body).toContain("hello world");
    expect(input.body).toContain("<!-- ghostrail -->");
  });
});

describe("LinearSource.reassignToHuman", () => {
  it("reassigns to the prior assignee from the most recent to-viewer history entry", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      historyNodes: [
        {
          createdAt: "2026-01-01T00:00:00.000Z",
          fromAssignee: { id: "human-9" },
          toAssignee: { id: "bot-1" },
        },
      ],
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reassignToHuman(item);

    const ops = fake.ops();
    expect(ops).toContain("IssueHistory");
    expect(ops).toContain("IssueUpdate");
    expect(ops.indexOf("IssueHistory")).toBeLessThan(ops.indexOf("IssueUpdate"));

    expect(fake.callFor("IssueHistory")?.variables.id).toBe("uuid-a");
    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input.assigneeId).toBe("human-9");
  });

  it("reassigns to null when the only to-viewer entry had no prior assignee", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      historyNodes: [
        {
          createdAt: "2026-01-01T00:00:00.000Z",
          fromAssignee: null,
          toAssignee: { id: "bot-1" },
        },
      ],
    });
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reassignToHuman(item);

    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input.assigneeId).toBeNull();
  });
});

describe("LinearSource.reset", () => {
  it("issues IssueUpdate with assigneeId null and the reset state id", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], state: "Backlog" },
      resetState: "Todo",
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reset(item);

    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input.assigneeId).toBeNull();
    expect(input.stateId).toBe("s-todo");
  });

  it("defaults resetState to eligible.state when resetState is not given", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [
        { id: "s-inprog", name: "In Progress" },
        { id: "s-backlog", name: "Backlog" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], state: "Backlog" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reset(item);

    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input.stateId).toBe("s-backlog");
  });

  it("preserves the bot assignee when eligible.assignee is 'me'", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me", state: "Todo" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reset(item);

    const input = fake.callFor("IssueUpdate")?.variables.input as Record<string, unknown>;
    expect(input).toEqual({ stateId: "s-todo" });
    expect("assigneeId" in input).toBe(false);
  });

  it("is a no-op in 'me' mode when resetState does not resolve to a workflow state", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [{ id: "s-backlog", name: "Backlog" }],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await source.reset(item);

    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });
});

describe("LinearSource uuid guard", () => {
  const unknownItem: WorkItem = { id: "TJ-999", title: "never listed" };

  it("rejects claim for an item never returned by listEligible", async () => {
    const fake = makeFakeRequester();
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });
    await expect(source.claim(unknownItem)).rejects.toThrow();
  });

  it("rejects comment for an item never returned by listEligible", async () => {
    const fake = makeFakeRequester();
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });
    await expect(source.comment(unknownItem, "body")).rejects.toThrow();
  });

  it("rejects reset for an item never returned by listEligible", async () => {
    const fake = makeFakeRequester();
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: baseEligible });
    await expect(source.reset(unknownItem)).rejects.toThrow();
  });
});

describe("LinearSource explicit workflow state validation", () => {
  it("throws a clear error listing available states when explicit inProgressState is unknown on listEligible bootstrap", async () => {
    const fake = makeFakeRequester({
      states: [
        { id: "s-inprog", name: "In Progress" },
        { id: "s-todo", name: "Todo" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: { labels: [], assignee: "me" },
      inProgressState: "In Progres",
    });

    await expect(source.listEligible()).rejects.toThrow(
      /source\.in_progress_state "In Progres" does not exist in team "TJ" workflow states\. Available states: In Progress, Todo/,
    );
    expect(fake.ops()).toEqual(["Bootstrap"]);
  });

  it("throws a clear error listing available states when explicit inProgressState is unknown on claim", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [
        { id: "s-inprog", name: "In Progress" },
        { id: "s-todo", name: "Todo" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: baseEligible,
      inProgressState: "Wroking",
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await expect(source.claim(item)).rejects.toThrow(
      /source\.in_progress_state "Wroking" does not exist in team "TJ" workflow states\. Available states: In Progress, Todo/,
    );
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("throws a clear error listing available states when explicit resetState is unknown on bootstrap", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [
        { id: "s-inprog", name: "In Progress" },
        { id: "s-todo", name: "Todo" },
        { id: "s-attn", name: "Needs Attention" },
      ],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: baseEligible,
      resetState: "Needs Atention",
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await expect(source.reset(item)).rejects.toThrow(
      /source\.reset_state "Needs Atention" does not exist in team "TJ" workflow states\. Available states: In Progress, Todo, Needs Attention/,
    );
    expect(fake.callFor("IssueUpdate")).toBeUndefined();
  });

  it("keeps silent fallback for omitted inProgressState and resetState defaults when those states are absent", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [{ id: "uuid-a", identifier: "TJ-12", title: "t", url: "u" }],
      states: [{ id: "s-backlog", name: "Backlog" }],
    });
    const source = new LinearSource(fake.requester, {
      team: "TJ",
      eligible: baseEligible,
    });

    const item = (await source.listEligible())[0] as WorkItem;
    await expect(source.claim(item)).resolves.toBe(true);
    await expect(source.reset(item)).resolves.toBeUndefined();

    const updates = fake.calls.filter((c) => c.query.includes("IssueUpdate"));
    expect(updates).toHaveLength(2);
    expect(updates[0]?.variables.input).toEqual({ assigneeId: "bot-1" });
    expect(updates[1]?.variables.input).toEqual({ assigneeId: null });
  });
});

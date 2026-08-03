import { describe, expect, it, vi } from "vitest";
import type { EligibleFilter } from "../../src/config/index.js";
import { LinearSource } from "../../src/source/linear.js";

/** A fake Linear requester that returns canned payloads keyed by operation name. */
function makeRequester() {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const request = vi.fn(
    async (query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> => {
      calls.push({ query, variables });
      if (query.includes("EligibleIssues")) {
        return {
          issues: {
            nodes: [{ id: "uuid-1", identifier: "TJ-1", title: "Bug", url: "http://x/TJ-1" }],
          },
        };
      }
      if (query.includes("Bootstrap")) {
        return {
          viewer: { id: "user-me" },
          workflowStates: {
            nodes: [
              { id: "s-todo", name: "Todo" },
              { id: "s-prog", name: "In Progress" },
            ],
          },
        };
      }
      if (query.includes("IssueUpdate")) return { issueUpdate: { success: true } };
      if (query.includes("CommentCreate")) return { commentCreate: { success: true } };
      return {};
    },
  );
  return { request, calls };
}

const eligible: EligibleFilter = { state: "Todo", labels: ["factory"], unassigned: true };
const item = { id: "TJ-1", title: "Bug" };

describe("LinearSource", () => {
  it("listEligible maps issue nodes to work items", async () => {
    const { request } = makeRequester();
    const source = new LinearSource(request, { teamKey: "TJ", eligible });
    expect(await source.listEligible()).toEqual([
      { id: "TJ-1", title: "Bug", url: "http://x/TJ-1" },
    ]);
  });

  it("claim moves the issue to the in-progress state and assigns the viewer", async () => {
    const { request, calls } = makeRequester();
    const source = new LinearSource(request, { teamKey: "TJ", eligible });
    await source.listEligible();
    expect(await source.claim(item)).toBe(true);
    const update = calls.find((c) => c.query.includes("IssueUpdate"));
    expect(update?.variables).toEqual({
      id: "uuid-1",
      input: { stateId: "s-prog", assigneeId: "user-me" },
    });
  });

  it("comment posts the body to the issue", async () => {
    const { request, calls } = makeRequester();
    const source = new LinearSource(request, { teamKey: "TJ", eligible });
    await source.listEligible();
    await source.comment(item, "needs a decision");
    const created = calls.find((c) => c.query.includes("CommentCreate"));
    expect(created?.variables).toEqual({ input: { issueId: "uuid-1", body: "needs a decision" } });
  });

  it("reset returns the issue to the reset state, unassigned", async () => {
    const { request, calls } = makeRequester();
    const source = new LinearSource(request, { teamKey: "TJ", eligible });
    await source.listEligible();
    await source.reset(item);
    const update = calls.find((c) => c.query.includes("IssueUpdate"));
    expect(update?.variables).toEqual({
      id: "uuid-1",
      input: { stateId: "s-todo", assigneeId: null },
    });
  });

  it("throws when acting on an issue that was never listed", async () => {
    const { request } = makeRequester();
    const source = new LinearSource(request, { teamKey: "TJ", eligible });
    await expect(source.comment({ id: "TJ-999", title: "x" }, "hi")).rejects.toThrow(/TJ-999/);
  });
});

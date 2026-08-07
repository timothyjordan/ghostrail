import { describe, expect, it } from "vitest";
import type {
  Comment,
  Source,
  SubIssueSpec,
  TriageSource,
  WorkItem,
} from "../../src/loop/ports.js";
import { applyTriagePlan } from "../../src/triage/apply.js";
import type { TriageResult } from "../../src/triage/apply.js";
import type { TriagePlan } from "../../src/triage/plan.js";

/**
 * A fake TriageSource that records every call in an ordered log, so tests can
 * assert both what was called and the relative ordering of calls. `createSubIssue`
 * returns a deterministic WorkItem per call (SUB-1, SUB-2, ...).
 */
type Call =
  | { kind: "createSubIssue"; parent: WorkItem; spec: SubIssueSpec; returned: WorkItem }
  | { kind: "linkBlockedBy"; blocked: WorkItem; blocker: WorkItem }
  | { kind: "markDecomposed"; parent: WorkItem }
  | { kind: "comment"; item: WorkItem; body: string };

function makeFakeSource() {
  const calls: Call[] = [];
  let n = 0;

  const notImplemented = (name: string) => async (): Promise<never> => {
    throw new Error(`${name} should not be called during applyTriagePlan`);
  };

  const source: TriageSource = {
    // Base Source methods
    listSubIssues: (async () => []) as TriageSource["listSubIssues"],
    listEligible: notImplemented("listEligible") as Source["listEligible"],
    claim: notImplemented("claim") as unknown as Source["claim"],
    listComments: (async (): Promise<Comment[]> => []) as Source["listComments"],
    reassignToHuman: notImplemented("reassignToHuman") as unknown as Source["reassignToHuman"],
    reset: notImplemented("reset") as unknown as Source["reset"],

    async comment(item: WorkItem, body: string): Promise<void> {
      calls.push({ kind: "comment", item, body });
    },

    // TriageSource methods
    async createSubIssue(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem> {
      n += 1;
      const returned: WorkItem = { id: `SUB-${n}`, title: spec.title };
      calls.push({ kind: "createSubIssue", parent, spec, returned });
      return returned;
    },
    async linkBlockedBy(blocked: WorkItem, blocker: WorkItem): Promise<void> {
      calls.push({ kind: "linkBlockedBy", blocked, blocker });
    },
    async markDecomposed(parent: WorkItem): Promise<void> {
      calls.push({ kind: "markDecomposed", parent });
    },
  };

  return { source, calls };
}

const parent: WorkItem = { id: "TJ-1", title: "Parent item" };

function countKind(calls: Call[], kind: Call["kind"]): number {
  return calls.filter((c) => c.kind === kind).length;
}

describe("applyTriagePlan", () => {
  it("noop plan: comments and marks decomposed, creates no sub-issues", async () => {
    const { source, calls } = makeFakeSource();
    const plan: TriagePlan = { status: "noop", reason: "atomic" };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    expect(result).toEqual({ itemId: parent.id, state: "noop" });

    expect(countKind(calls, "createSubIssue")).toBe(0);
    expect(countKind(calls, "linkBlockedBy")).toBe(0);
    expect(countKind(calls, "comment")).toBe(1);
    expect(countKind(calls, "markDecomposed")).toBe(1);

    // comment posted on the parent, markDecomposed on the parent.
    const comment = calls.find((c) => c.kind === "comment");
    expect(comment && comment.kind === "comment" && comment.item.id).toBe(parent.id);
    const marked = calls.find((c) => c.kind === "markDecomposed");
    expect(marked && marked.kind === "markDecomposed" && marked.parent.id).toBe(parent.id);
  });

  it("split plan with 3 sub-issues, index 2 dependsOn [0,1]", async () => {
    const { source, calls } = makeFakeSource();
    const plan: TriagePlan = {
      status: "split",
      reason: "decompose",
      subIssues: [
        { title: "First", description: "desc-0" },
        { title: "Second" },
        { title: "Third", description: "desc-2", dependsOn: [0, 1] },
      ],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    // createSubIssue called 3 times, in order, with the right title/description.
    const creates = calls.filter(
      (c): c is Extract<Call, { kind: "createSubIssue" }> => c.kind === "createSubIssue",
    );
    expect(creates).toHaveLength(3);
    expect(creates[0]?.spec).toEqual({ title: "First", description: "desc-0" });
    // description only passed through when present.
    expect(creates[1]?.spec).toEqual({ title: "Second" });
    expect(creates[1]?.spec).not.toHaveProperty("description");
    expect(creates[2]?.spec).toEqual({ title: "Third", description: "desc-2" });
    // parent passed through on every create.
    for (const c of creates) expect(c.parent.id).toBe(parent.id);

    const createdIds = creates.map((c) => c.returned.id);
    expect(createdIds).toEqual(["SUB-1", "SUB-2", "SUB-3"]);

    // result reports state split with the created ids in order.
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["SUB-1", "SUB-2", "SUB-3"],
    });

    // linkBlockedBy called twice: (created[2], created[0]) and (created[2], created[1]).
    const links = calls.filter(
      (c): c is Extract<Call, { kind: "linkBlockedBy" }> => c.kind === "linkBlockedBy",
    );
    expect(links).toHaveLength(2);
    expect(links[0]?.blocked.id).toBe("SUB-3");
    expect(links[0]?.blocker.id).toBe("SUB-1");
    expect(links[1]?.blocked.id).toBe("SUB-3");
    expect(links[1]?.blocker.id).toBe("SUB-2");

    // a summary comment posted on the parent.
    const comment = calls.find((c) => c.kind === "comment");
    expect(comment && comment.kind === "comment" && comment.item.id).toBe(parent.id);
    expect(countKind(calls, "comment")).toBe(1);

    // markDecomposed called once, on the parent.
    expect(countKind(calls, "markDecomposed")).toBe(1);

    // Ordering: all createSubIssue calls precede any linkBlockedBy call.
    const lastCreateIdx = calls.map((c) => c.kind).lastIndexOf("createSubIssue");
    const firstLinkIdx = calls.map((c) => c.kind).indexOf("linkBlockedBy");
    expect(lastCreateIdx).toBeLessThan(firstLinkIdx);

    // markDecomposed is the very last call.
    expect(calls.at(-1)?.kind).toBe("markDecomposed");
  });

  it("split plan: a sub-issue without dependsOn gets no linkBlockedBy", async () => {
    const { source, calls } = makeFakeSource();
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Only one" }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    expect(countKind(calls, "createSubIssue")).toBe(1);
    expect(countKind(calls, "linkBlockedBy")).toBe(0);
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["SUB-1"],
    });
  });
});

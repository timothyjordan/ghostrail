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
 * Resumability tests for applyTriagePlan.
 *
 * The oracle here comes from the stated contract: a `split` plan first asks the
 * source which sub-issues already exist under the parent, reuses any whose title
 * matches (trimmed) a planned title, creates only the rest, skips blocked-by
 * links whose two endpoints were both pre-existing, and reports every resulting
 * sub-issue id (reused and created) in plan order.
 */
type Call =
  | { kind: "listSubIssues"; parent: WorkItem }
  | { kind: "createSubIssue"; parent: WorkItem; spec: SubIssueSpec; returned: WorkItem }
  | { kind: "linkBlockedBy"; blocked: WorkItem; blocker: WorkItem }
  | { kind: "markDecomposed"; parent: WorkItem }
  | { kind: "comment"; item: WorkItem; body: string };

/**
 * A fake TriageSource with an ordered call log. `existing` scripts what
 * `listSubIssues` returns; `createSubIssue` mints NEW-1, NEW-2, ... so created
 * sub-issues are always distinguishable from reused ones.
 */
function makeFakeSource(existing: WorkItem[] = []) {
  const calls: Call[] = [];
  let n = 0;

  const notImplemented = (name: string) => async (): Promise<never> => {
    throw new Error(`${name} should not be called during applyTriagePlan`);
  };

  const source: TriageSource = {
    // Base Source methods
    listEligible: notImplemented("listEligible") as Source["listEligible"],
    claim: notImplemented("claim") as unknown as Source["claim"],
    listComments: (async (): Promise<Comment[]> => []) as Source["listComments"],
    reassignToHuman: notImplemented("reassignToHuman") as unknown as Source["reassignToHuman"],
    reset: notImplemented("reset") as unknown as Source["reset"],

    async comment(item: WorkItem, body: string): Promise<void> {
      calls.push({ kind: "comment", item, body });
    },

    // TriageSource methods
    async listSubIssues(parentItem: WorkItem): Promise<WorkItem[]> {
      calls.push({ kind: "listSubIssues", parent: parentItem });
      return existing.map((item) => ({ ...item }));
    },
    async createSubIssue(parentItem: WorkItem, spec: SubIssueSpec): Promise<WorkItem> {
      n += 1;
      const returned: WorkItem = { id: `NEW-${n}`, title: spec.title };
      calls.push({ kind: "createSubIssue", parent: parentItem, spec, returned });
      return returned;
    },
    async linkBlockedBy(blocked: WorkItem, blocker: WorkItem): Promise<void> {
      calls.push({ kind: "linkBlockedBy", blocked, blocker });
    },
    async markDecomposed(parentItem: WorkItem): Promise<void> {
      calls.push({ kind: "markDecomposed", parent: parentItem });
    },
  };

  return { source, calls };
}

const parent: WorkItem = { id: "TJ-1", title: "Parent item" };

function countKind(calls: Call[], kind: Call["kind"]): number {
  return calls.filter((c) => c.kind === kind).length;
}

function creates(calls: Call[]): Extract<Call, { kind: "createSubIssue" }>[] {
  return calls.filter(
    (c): c is Extract<Call, { kind: "createSubIssue" }> => c.kind === "createSubIssue",
  );
}

function links(calls: Call[]): Extract<Call, { kind: "linkBlockedBy" }>[] {
  return calls.filter(
    (c): c is Extract<Call, { kind: "linkBlockedBy" }> => c.kind === "linkBlockedBy",
  );
}

describe("applyTriagePlan resumability", () => {
  it("full resume: every planned sub-issue already exists, so none are created", async () => {
    const { source, calls } = makeFakeSource([
      { id: "OLD-1", title: "Alpha" },
      { id: "OLD-2", title: "Beta" },
    ]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Alpha" }, { title: "Beta" }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    expect(countKind(calls, "createSubIssue")).toBe(0);
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["OLD-1", "OLD-2"],
    });

    // The parent is still commented on and still marked decomposed, last.
    expect(countKind(calls, "comment")).toBe(1);
    const comment = calls.find((c) => c.kind === "comment");
    expect(comment && comment.kind === "comment" && comment.item.id).toBe(parent.id);
    expect(countKind(calls, "markDecomposed")).toBe(1);
    expect(calls.at(-1)?.kind).toBe("markDecomposed");
  });

  it("partial resume: creates only the sub-issue that does not exist yet", async () => {
    const { source, calls } = makeFakeSource([{ id: "OLD-1", title: "Alpha" }]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Alpha" }, { title: "Beta" }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    const created = creates(calls);
    expect(created).toHaveLength(1);
    expect(created[0]?.spec.title).toBe("Beta");
    expect(created[0]?.parent.id).toBe(parent.id);

    // Ids follow plan order: the reused one first, then the newly created one.
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["OLD-1", "NEW-1"],
    });
  });

  it("fresh run: no existing children, so both sub-issues are created", async () => {
    const { source, calls } = makeFakeSource([]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Alpha" }, { title: "Beta" }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    const created = creates(calls);
    expect(created).toHaveLength(2);
    expect(created.map((c) => c.spec.title)).toEqual(["Alpha", "Beta"]);
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["NEW-1", "NEW-2"],
    });
  });

  it("calls listSubIssues before any createSubIssue", async () => {
    const { source, calls } = makeFakeSource([]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Alpha" }, { title: "Beta" }],
    };

    await applyTriagePlan(source, parent, plan);

    const kinds = calls.map((c) => c.kind);
    const listIdx = kinds.indexOf("listSubIssues");
    const firstCreateIdx = kinds.indexOf("createSubIssue");
    expect(listIdx).toBeGreaterThanOrEqual(0);
    expect(firstCreateIdx).toBeGreaterThanOrEqual(0);
    expect(listIdx).toBeLessThan(firstCreateIdx);

    // Asked about this parent, exactly once.
    expect(countKind(calls, "listSubIssues")).toBe(1);
    const listed = calls.find((c) => c.kind === "listSubIssues");
    expect(listed && listed.kind === "listSubIssues" && listed.parent.id).toBe(parent.id);
  });

  it("matches titles after trimming whitespace on both sides", async () => {
    const { source, calls } = makeFakeSource([{ id: "OLD-1", title: "  Alpha  " }]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "Alpha" }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    expect(countKind(calls, "createSubIssue")).toBe(0);
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["OLD-1"],
    });
  });

  it("re-applies blocked-by links when both endpoints were reused and ignores duplicate-relation errors", async () => {
    const { source, calls } = makeFakeSource([
      { id: "OLD-A", title: "A" },
      { id: "OLD-B", title: "B" },
    ]);
    source.linkBlockedBy = async (blocked, blocker) => {
      calls.push({ kind: "linkBlockedBy", blocked, blocker });
      throw new Error("Linear GraphQL error: Issue relation already exists");
    };
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "A" }, { title: "B", dependsOn: [0] }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    expect(countKind(calls, "createSubIssue")).toBe(0);
    expect(countKind(calls, "linkBlockedBy")).toBe(1);
    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["OLD-A", "OLD-B"],
    });
  });

  it("propagates non-duplicate linkBlockedBy errors on retry", async () => {
    const { source } = makeFakeSource([
      { id: "OLD-A", title: "A" },
      { id: "OLD-B", title: "B" },
    ]);
    source.linkBlockedBy = async () => {
      throw new Error("Linear HTTP 500: internal server error");
    };
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "A" }, { title: "B", dependsOn: [0] }],
    };

    await expect(applyTriagePlan(source, parent, plan)).rejects.toThrow("Linear HTTP 500");
  });

  it("makes the blocked-by link when one endpoint is newly created", async () => {
    const { source, calls } = makeFakeSource([{ id: "OLD-A", title: "A" }]);
    const plan: TriagePlan = {
      status: "split",
      subIssues: [{ title: "A" }, { title: "B", dependsOn: [0] }],
    };

    const result: TriageResult = await applyTriagePlan(source, parent, plan);

    const created = creates(calls);
    expect(created).toHaveLength(1);
    expect(created[0]?.spec.title).toBe("B");

    const made = links(calls);
    expect(made).toHaveLength(1);
    expect(made[0]?.blocked.id).toBe("NEW-1");
    expect(made[0]?.blocker.id).toBe("OLD-A");

    expect(result).toEqual({
      itemId: parent.id,
      state: "split",
      createdIds: ["OLD-A", "NEW-1"],
    });
  });
});

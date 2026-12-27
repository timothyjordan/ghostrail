import { describe, expect, it } from "vitest";
import type { EligibleFilter } from "../../src/config/schema.js";
import type { SubIssueSpec, WorkItem } from "../../src/loop/ports.js";
import { LinearSource } from "../../src/source/linear.js";
import type { LinearRequester } from "../../src/source/linear.js";

/**
 * Oracle derived from the spec of the Linear triage write verbs (createSubIssue,
 * linkBlockedBy, markDecomposed), not from the adapter's implementation. A FAKE
 * requester dispatches on the GraphQL operation-name substring in the query text
 * and returns canned payloads, recording each call so we can assert on the
 * operations issued and the variables passed.
 */

interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
}

interface IssueNode {
  id: string;
  identifier: string;
  title: string;
  url?: string;
  project?: { id: string };
}

interface FakeOptions {
  /** Nodes returned by EligibleIssues (used to seed known UUIDs). */
  eligibleNodes?: IssueNode[];
  /** Issue returned by IssueCreate's issueCreate.issue payload. */
  createdIssue?: IssueNode;
}

const OP_NAMES = [
  "Bootstrap",
  "EligibleIssues",
  "IssueRelationCreate",
  "IssueCreate",
  "IssueUpdate",
] as const;

function opNameOf(query: string): string {
  // IssueRelationCreate must be tested before IssueCreate because the former
  // contains the latter as a substring; the array order above guarantees that.
  for (const name of OP_NAMES) {
    if (query.includes(name)) return name;
  }
  return "Unknown";
}

function makeFakeRequester(opts: FakeOptions = {}): {
  requester: LinearRequester;
  calls: RecordedCall[];
  ops: () => string[];
  callFor: (op: string) => RecordedCall | undefined;
  callsFor: (op: string) => RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const eligibleNodes = opts.eligibleNodes ?? [];
  const createdIssue = opts.createdIssue ?? {
    id: "uuid-new",
    identifier: "TJ-100",
    title: "created",
    url: "https://x/TJ-100",
  };

  const requester: LinearRequester = async (query, variables) => {
    calls.push({ query, variables });
    switch (opNameOf(query)) {
      case "Bootstrap":
        return {
          viewer: { id: "bot-1" },
          teams: { nodes: [{ id: "team-1" }] },
          workflowStates: { nodes: [] },
        };
      case "EligibleIssues":
        return { issues: { nodes: eligibleNodes } };
      case "IssueCreate":
        return { issueCreate: { success: true, issue: createdIssue } };
      case "IssueRelationCreate":
        return { issueRelationCreate: { success: true } };
      case "IssueUpdate":
        return { issueUpdate: { success: true } };
      default:
        throw new Error(`unexpected operation in query: ${query}`);
    }
  };

  return {
    requester,
    calls,
    ops: () => calls.map((c) => opNameOf(c.query)),
    callFor: (op) => calls.find((c) => opNameOf(c.query) === op),
    callsFor: (op) => calls.filter((c) => opNameOf(c.query) === op),
  };
}

const baseEligible: EligibleFilter = { labels: [] };

function newSource(requester: LinearRequester): LinearSource {
  return new LinearSource(requester, { team: "TJ", eligible: baseEligible });
}

/** Seed the adapter's identifier->UUID cache by listing the given nodes. */
async function seed(source: LinearSource): Promise<WorkItem[]> {
  return source.listEligible();
}

describe("LinearSource.createSubIssue", () => {
  it("builds IssueCreate input with teamId, title, parentId and returns the mapped WorkItem", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-parent", identifier: "TJ-1", title: "Parent", url: "https://x/TJ-1" },
      ],
      createdIssue: {
        id: "uuid-child",
        identifier: "TJ-2",
        title: "Child work",
        url: "https://x/TJ-2",
      },
    });
    const source = newSource(fake.requester);

    const parent = (await seed(source))[0] as WorkItem;
    const spec: SubIssueSpec = { title: "Child work" };
    const result = await source.createSubIssue(parent, spec);

    const create = fake.callFor("IssueCreate");
    expect(create).toBeDefined();
    const input = create?.variables.input as Record<string, unknown>;
    expect(input.teamId).toBe("team-1");
    expect(input.title).toBe("Child work");
    expect(input.parentId).toBe("uuid-parent");

    expect(result).toEqual({ id: "TJ-2", title: "Child work", url: "https://x/TJ-2" });
  });

  it("omits description when not provided and includes it when provided", async () => {
    const fakeNo = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-parent", identifier: "TJ-1", title: "Parent", url: "https://x/TJ-1" },
      ],
    });
    const sourceNo = newSource(fakeNo.requester);
    const parentNo = (await seed(sourceNo))[0] as WorkItem;
    await sourceNo.createSubIssue(parentNo, { title: "No desc" });
    const inputNo = fakeNo.callFor("IssueCreate")?.variables.input as Record<string, unknown>;
    expect("description" in inputNo).toBe(false);

    const fakeYes = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-parent", identifier: "TJ-1", title: "Parent", url: "https://x/TJ-1" },
      ],
    });
    const sourceYes = newSource(fakeYes.requester);
    const parentYes = (await seed(sourceYes))[0] as WorkItem;
    await sourceYes.createSubIssue(parentYes, { title: "With desc", description: "the body" });
    const inputYes = fakeYes.callFor("IssueCreate")?.variables.input as Record<string, unknown>;
    expect(inputYes.description).toBe("the body");
  });

  it("caches the created identifier so it is usable as a blocker without re-listing", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-parent", identifier: "TJ-1", title: "Parent", url: "https://x/TJ-1" },
        { id: "uuid-blocked", identifier: "TJ-9", title: "Blocked", url: "https://x/TJ-9" },
      ],
      createdIssue: { id: "uuid-child", identifier: "TJ-2", title: "Child", url: "https://x/TJ-2" },
    });
    const source = newSource(fake.requester);

    const _seeded = await seed(source);
    const parent = _seeded[0] as WorkItem;
    const blocked = _seeded[1] as WorkItem;
    const created = await source.createSubIssue(parent, { title: "Child" });

    // The newly created sub-issue (TJ-2) was never listed, but its UUID should
    // now be cached; using it as a blocker must not throw "unknown issue".
    await expect(source.linkBlockedBy(blocked, created)).resolves.toBeUndefined();

    const rel = fake.callFor("IssueRelationCreate");
    const input = rel?.variables.input as Record<string, unknown>;
    expect(input.issueId).toBe("uuid-child");
    expect(input.relatedIssueId).toBe("uuid-blocked");
  });

  it("forwards parent projectId into IssueCreate when the parent root has a project", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        {
          id: "uuid-parent",
          identifier: "TJ-1",
          title: "Weekly check #weekly",
          url: "https://x/TJ-1",
          project: { id: "proj-42" },
        },
      ],
      createdIssue: { id: "uuid-child", identifier: "TJ-2", title: "Child", url: "https://x/TJ-2" },
    });
    const source = newSource(fake.requester);

    const parent = (await seed(source))[0] as WorkItem;
    await source.createSubIssue(parent, { title: "Child" });

    const create = fake.callFor("IssueCreate");
    const input = create?.variables.input as Record<string, unknown>;
    expect(input.projectId).toBe("proj-42");
  });
});

describe("LinearSource.linkBlockedBy", () => {
  it("issues IssueRelationCreate with blocker as issueId and type 'blocks'", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-blocked", identifier: "TJ-5", title: "Blocked", url: "https://x/TJ-5" },
        { id: "uuid-blocker", identifier: "TJ-6", title: "Blocker", url: "https://x/TJ-6" },
      ],
    });
    const source = newSource(fake.requester);

    const _seeded = await seed(source);
    const blocked = _seeded[0] as WorkItem;
    const blocker = _seeded[1] as WorkItem;
    await source.linkBlockedBy(blocked, blocker);

    const rel = fake.callFor("IssueRelationCreate");
    expect(rel).toBeDefined();
    const input = rel?.variables.input as Record<string, unknown>;
    expect(input.issueId).toBe("uuid-blocker");
    expect(input.relatedIssueId).toBe("uuid-blocked");
    expect(input.type).toBe("blocks");
  });
});

describe("LinearSource.markDecomposed", () => {
  it("issues IssueUpdate for the parent uuid with assigneeId null", async () => {
    const fake = makeFakeRequester({
      eligibleNodes: [
        { id: "uuid-parent", identifier: "TJ-1", title: "Parent", url: "https://x/TJ-1" },
      ],
    });
    const source = newSource(fake.requester);

    const parent = (await seed(source))[0] as WorkItem;
    await source.markDecomposed(parent);

    const update = fake.callFor("IssueUpdate");
    expect(update).toBeDefined();
    expect(update?.variables.id).toBe("uuid-parent");
    const input = update?.variables.input as Record<string, unknown>;
    expect(input.assigneeId).toBeNull();
  });
});

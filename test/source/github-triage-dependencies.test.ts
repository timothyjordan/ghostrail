import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../src/loop/ports.js";
import type { GhRunner } from "../../src/publish/gh.js";
import { GHOSTRAIL_MARKER } from "../../src/publish/githost.js";
import { GitHubIssuesSource } from "../../src/source/github.js";
import { applyTriagePlan } from "../../src/triage/apply.js";

/**
 * Oracle: `specs/github-issues-parity.spec.md` (TJ-2302) and
 * `specs/epic-dependencies.spec.md` (TJ-1638).
 *
 * All calls go through a fake `GhRunner`; nothing reaches the network or `gh`.
 */

interface FakeIssuePayload {
  id?: number;
  number: number;
  title: string;
  html_url?: string;
  body?: string;
  state?: string;
  assignees?: Array<{ login: string }>;
  labels?: Array<{ name: string }>;
  author_association?: string;
  sub_issues_summary?: { total: number; completed?: number; percent_completed?: number };
  issue_dependencies_summary?: {
    blocked_by?: number;
    blocking?: number;
    total_blocked_by?: number;
    total_blocking?: number;
  };
  parent_issue_url?: string | null;
  repository_url?: string;
  pull_request?: Record<string, unknown>;
}

interface FakeGitHubOptions {
  viewer?: string;
  issues?: FakeIssuePayload[];
  issueByNumber?: Record<number, FakeIssuePayload>;
  subIssuesByParent?: Record<number, FakeIssuePayload[]>;
  blockersByNumber?: Record<number, FakeIssuePayload[]>;
  parentByNumber?: Record<number, FakeIssuePayload>;
  ownershipByNumber?: Record<
    number,
    {
      author?: { login: string };
      assignees?: Array<{ login: string }>;
      labels?: Array<{ name: string }>;
    }
  >;
  nextCreatedNumber?: number;
  nextCreatedDatabaseId?: number;
  failOn?: (args: readonly string[]) => string | undefined;
}

function makeFakeGh(opts: FakeGitHubOptions = {}): {
  runner: GhRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const viewer = opts.viewer ?? "factory-bot";
  let nextNum = opts.nextCreatedNumber ?? 100;
  let nextDbId = opts.nextCreatedDatabaseId ?? 9000;
  const subIssues = new Map<number, FakeIssuePayload[]>();
  const commentsByNumber = new Map<
    number,
    Array<{ author: { login: string }; body: string; createdAt: string; authorAssociation: string }>
  >();
  for (const [k, v] of Object.entries(opts.subIssuesByParent ?? {})) {
    subIssues.set(Number(k), [...v]);
  }
  const issuesByDbId = new Map<number, FakeIssuePayload>();
  for (const issue of opts.issues ?? []) {
    if (issue.id !== undefined) issuesByDbId.set(issue.id, issue);
  }
  for (const issue of Object.values(opts.issueByNumber ?? {})) {
    if (issue.id !== undefined) issuesByDbId.set(issue.id, issue);
  }

  const runner: GhRunner = async (args) => {
    const argv = [...args];
    calls.push(argv);

    const failMsg = opts.failOn?.(argv);
    if (failMsg !== undefined) {
      return { exitCode: 1, stdout: "", stderr: failMsg };
    }

    if (argv[0] === "api" && argv[1] === "user") {
      return { exitCode: 0, stdout: `${viewer}\n`, stderr: "" };
    }

    // POST endpoints
    if (argv[0] === "api" && argv[1] === "--method" && argv[2] === "POST") {
      const endpoint = argv[3] ?? "";

      // Create issue: POST repos/{owner}/{repo}/issues
      if (/^repos\/[^/]+\/[^/]+\/issues$/.test(endpoint)) {
        let title = "";
        let body: string | undefined;
        for (let i = 4; i < argv.length; i += 2) {
          const flag = argv[i];
          const val = argv[i + 1] ?? "";
          if (flag === "-f" && val.startsWith("title=")) title = val.slice("title=".length);
          if (flag === "-f" && val.startsWith("body=")) body = val.slice("body=".length);
        }
        const created: FakeIssuePayload = {
          id: nextDbId++,
          number: nextNum++,
          title,
          html_url: `https://github.com/owner/repo/issues/${nextNum - 1}`,
          ...(body === undefined ? {} : { body }),
          state: "open",
          assignees: [],
          labels: [],
          author_association: "OWNER",
        };
        if (created.id !== undefined) issuesByDbId.set(created.id, created);
        return { exitCode: 0, stdout: JSON.stringify(created), stderr: "" };
      }

      // Attach sub-issue: POST repos/{owner}/{repo}/issues/{parent}/sub_issues
      const addSubMatch = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues$/.exec(endpoint);
      if (addSubMatch?.[1] !== undefined) {
        const parentNum = Number(addSubMatch[1]);
        const fIdx = argv.indexOf("-F");
        const field = fIdx >= 0 ? (argv[fIdx + 1] ?? "") : "";
        const childDbId = Number(field.replace(/^sub_issue_id=/, ""));
        const child = issuesByDbId.get(childDbId);
        if (child !== undefined) {
          const list = subIssues.get(parentNum) ?? [];
          list.push(child);
          subIssues.set(parentNum, list);
        }
        return { exitCode: 0, stdout: JSON.stringify(child ?? {}), stderr: "" };
      }

      // Add blocked_by dependency
      if (/^repos\/[^/]+\/[^/]+\/issues\/\d+\/dependencies\/blocked_by$/.test(endpoint)) {
        return { exitCode: 0, stdout: "{}", stderr: "" };
      }
    }

    // PATCH endpoints (e.g. closing an orphan issue when sub-issue attach fails)
    if (argv[0] === "api" && argv[1] === "--method" && argv[2] === "PATCH") {
      const endpoint = argv[3] ?? "";
      if (/^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(endpoint)) {
        return { exitCode: 0, stdout: "{}", stderr: "" };
      }
    }

    // GET REST endpoints
    if (argv[0] === "api" && typeof argv[1] === "string") {
      const endpoint = argv[1];

      const subListMatch = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues(?:\?(.*))?$/.exec(
        endpoint,
      );
      if (subListMatch?.[1] !== undefined) {
        const params = new URLSearchParams(subListMatch[2] ?? "");
        const page = Number(params.get("page") ?? "1");
        const list = page === 1 ? (subIssues.get(Number(subListMatch[1])) ?? []) : [];
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }

      const blockersMatch =
        /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/dependencies\/blocked_by(?:\?(.*))?$/.exec(endpoint);
      if (blockersMatch?.[1] !== undefined) {
        const params = new URLSearchParams(blockersMatch[2] ?? "");
        const page = Number(params.get("page") ?? "1");
        const list = page === 1 ? (opts.blockersByNumber?.[Number(blockersMatch[1])] ?? []) : [];
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }

      const parentMatch = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/parent$/.exec(endpoint);
      if (parentMatch?.[1] !== undefined) {
        const parent = opts.parentByNumber?.[Number(parentMatch[1])];
        if (parent === undefined) {
          return { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
        }
        return { exitCode: 0, stdout: JSON.stringify(parent), stderr: "" };
      }

      const singleIssueMatch = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(endpoint);
      if (singleIssueMatch?.[1] !== undefined) {
        const num = Number(singleIssueMatch[1]);
        const issue =
          opts.issueByNumber?.[num] ?? opts.issues?.find((candidate) => candidate.number === num);
        if (issue === undefined) {
          return { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
        }
        return { exitCode: 0, stdout: JSON.stringify(issue), stderr: "" };
      }

      const listMatch = /^repos\/[^/]+\/[^/]+\/issues(?:\?(.*))?$/.exec(endpoint);
      if (listMatch !== null) {
        const params = new URLSearchParams(listMatch[1] ?? "");
        const page = Number(params.get("page") ?? "1");
        const list = page === 1 ? (opts.issues ?? []) : [];
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }
    }

    if (argv[0] === "issue" && argv[1] === "view") {
      const num = Number(argv[2]);
      const jsonIdx = argv.indexOf("--json");
      const fields = jsonIdx >= 0 ? argv[jsonIdx + 1] : "";
      if (fields === "comments") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ comments: commentsByNumber.get(num) ?? [] }),
          stderr: "",
        };
      }
      const ownership = opts.ownershipByNumber?.[num] ?? {
        author: { login: "alice" },
        assignees: [],
        labels: [],
      };
      return { exitCode: 0, stdout: JSON.stringify(ownership), stderr: "" };
    }

    if (argv[0] === "issue" && argv[1] === "comment") {
      const num = Number(argv[2]);
      const bodyIdx = argv.indexOf("--body");
      const body = bodyIdx >= 0 ? (argv[bodyIdx + 1] ?? "") : "";
      const existing = commentsByNumber.get(num) ?? [];
      existing.push({
        author: { login: viewer },
        body,
        createdAt: "2026-12-12T00:00:00Z",
        authorAssociation: "COLLABORATOR",
      });
      commentsByNumber.set(num, existing);
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    if (argv[0] === "issue" && argv[1] === "edit") {
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    return { exitCode: 1, stdout: "", stderr: `unexpected gh args: ${argv.join(" ")}` };
  };

  return { runner, calls };
}

describe("GitHubIssuesSource TriageSource methods", () => {
  it("listSubIssues returns trusted non-PR sub-issues and warns when skipping untrusted ones", async () => {
    const warnings: string[] = [];
    const { runner } = makeFakeGh({
      subIssuesByParent: {
        10: [
          {
            id: 101,
            number: 11,
            title: "Child one",
            html_url: "https://github.com/owner/repo/issues/11",
            body: "Details",
            author_association: "OWNER",
          },
          {
            id: 102,
            number: 12,
            title: "Untrusted child",
            author_association: "NONE",
          },
          {
            id: 103,
            number: 13,
            title: "Pull request disguised as issue",
            pull_request: { url: "https://api.github.com/repos/owner/repo/pulls/13" },
            author_association: "OWNER",
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"] },
      onWarn: (msg) => warnings.push(msg),
    });

    const subs = await source.listSubIssues({ id: "GH-10", title: "Parent" });
    expect(subs).toEqual([
      {
        id: "GH-11",
        title: "Child one",
        url: "https://github.com/owner/repo/issues/11",
        description: "Details",
      },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("skipped 1 sub-issue on GH-10");
  });

  it("createSubIssue uses raw -f fields (safe for @-prefixed titles) and attaches via sub_issue_id", async () => {
    const { runner, calls } = makeFakeGh({
      nextCreatedNumber: 55,
      nextCreatedDatabaseId: 7777,
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"] },
    });

    const created = await source.createSubIssue(
      { id: "GH-10", title: "Parent" },
      { title: "@scope/pkg: add parser", description: "Body text" },
    );

    expect(created).toEqual({
      id: "GH-55",
      title: "@scope/pkg: add parser",
      url: "https://github.com/owner/repo/issues/55",
    });

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/owner/repo/issues",
      "-f",
      "title=@scope/pkg: add parser",
      "-f",
      "body=Body text",
    ]);
    expect(calls[1]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/owner/repo/issues/10/sub_issues",
      "-F",
      "sub_issue_id=7777",
    ]);
  });

  it("linkBlockedBy resolves blocker database id (with cache) and treats duplicates as idempotent", async () => {
    const { runner, calls } = makeFakeGh({
      issueByNumber: {
        20: { id: 2020, number: 20, title: "Blocker", author_association: "OWNER" },
      },
      failOn: (args) => {
        if (
          args[0] === "api" &&
          args[2] === "POST" &&
          args[3] === "repos/owner/repo/issues/22/dependencies/blocked_by"
        ) {
          return "gh: Validation Failed: Issue is already blocked by this issue (HTTP 422)";
        }
        return undefined;
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"] },
    });

    await source.linkBlockedBy(
      { id: "GH-21", title: "Blocked" },
      { id: "GH-20", title: "Blocker" },
    );
    // Second call uses cached database id and ignores duplicate error
    await source.linkBlockedBy(
      { id: "GH-22", title: "Blocked 2" },
      { id: "GH-20", title: "Blocker" },
    );

    const issueLookups = calls.filter(
      (c) => c[0] === "api" && c[1] === "repos/owner/repo/issues/20",
    );
    expect(issueLookups).toHaveLength(1);
    expect(calls).toContainEqual([
      "api",
      "--method",
      "POST",
      "repos/owner/repo/issues/21/dependencies/blocked_by",
      "-F",
      "issue_id=2020",
    ]);
  });

  it("markDecomposed removes viewer assignee, inProgressLabel, and deduplicated triage labels", async () => {
    const { runner, calls } = makeFakeGh({ viewer: "factory-bot" });
    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"] },
      inProgressLabel: "in-progress",
      removeLabelsOnDecompose: ["triage", "in-progress"],
    });

    await source.markDecomposed({ id: "GH-10", title: "Parent" });

    const editCall = calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCall).toEqual([
      "issue",
      "edit",
      "10",
      "--remove-assignee",
      "factory-bot",
      "--remove-label",
      "triage",
      "--remove-label",
      "in-progress",
      "--repo",
      "owner/repo",
    ]);
  });

  it("applies a triage split plan end-to-end and resumes without duplicating existing sub-issues", async () => {
    const { runner, calls } = makeFakeGh({
      nextCreatedNumber: 101,
      nextCreatedDatabaseId: 5001,
      subIssuesByParent: {
        10: [
          {
            id: 4999,
            number: 99,
            title: "Step 1",
            html_url: "https://github.com/owner/repo/issues/99",
            author_association: "OWNER",
          },
        ],
      },
    });
    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"], assignee: "unassigned" },
      removeLabelsOnDecompose: ["triage"],
    });

    const parent: WorkItem = { id: "GH-10", title: "Big feature" };
    const result = await applyTriagePlan(source, parent, {
      status: "split",
      reason: "Two independent phases.",
      subIssues: [
        { title: "Step 1", description: "Already created" },
        { title: "Step 2", description: "Depends on step 1", dependsOn: [0] },
      ],
    });

    expect(result).toEqual({
      itemId: "GH-10",
      state: "split",
      createdIds: ["GH-99", "GH-101"],
    });

    // Step 1 was reused (no POST /issues for it), only Step 2 was created
    const createCalls = calls.filter(
      (c) => c[0] === "api" && c[2] === "POST" && c[3] === "repos/owner/repo/issues",
    );
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toContain("title=Step 2");

    // Blocked-by linked GH-101 -> GH-99 (database id 4999 cached from listSubIssues)
    expect(calls).toContainEqual([
      "api",
      "--method",
      "POST",
      "repos/owner/repo/issues/101/dependencies/blocked_by",
      "-F",
      "issue_id=4999",
    ]);

    // Parent commented and marked decomposed
    const commentCall = calls.find((c) => c[0] === "issue" && c[1] === "comment");
    expect(commentCall?.[4]).toContain("GH-99: Step 1");
    expect(commentCall?.[4]).toContain("GH-101: Step 2");
    expect(commentCall?.[4]).toContain(GHOSTRAIL_MARKER);
  });
});

describe("GitHubIssuesSource epic and dependency resolution", () => {
  it("expands an epic into its eligible open sub-issues and never returns the epic itself", async () => {
    const { runner } = makeFakeGh({
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          sub_issues_summary: { total: 3, completed: 1 },
          issue_dependencies_summary: { blocked_by: 0 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Already done",
            state: "closed",
            assignees: [],
            labels: [],
            author_association: "OWNER",
          },
          {
            id: 1002,
            number: 12,
            title: "Already assigned",
            state: "open",
            assignees: [{ login: "someone" }],
            labels: [],
            author_association: "OWNER",
          },
          {
            id: 1003,
            number: 13,
            title: "Ready sub-issue",
            html_url: "https://github.com/owner/repo/issues/13",
            body: "Do the work",
            state: "open",
            assignees: [],
            labels: [],
            author_association: "COLLABORATOR",
            issue_dependencies_summary: { blocked_by: 0 },
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
    });

    const items = await source.listEligible();
    expect(items).toEqual([
      {
        id: "GH-13",
        title: "Ready sub-issue",
        url: "https://github.com/owner/repo/issues/13",
        description: "Do the work",
      },
    ]);
  });

  it("does not fall back to working an epic when all of its sub-issues are untrusted", async () => {
    const warnings: string[] = [];
    const { runner } = makeFakeGh({
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          sub_issues_summary: { total: 1 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Untrusted sub",
            state: "open",
            assignees: [],
            labels: [],
            author_association: "FIRST_TIME_CONTRIBUTOR",
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      onWarn: (msg) => warnings.push(msg),
    });

    expect(await source.listEligible()).toEqual([]);
    expect(warnings.some((w) => w.includes("skipped 1 sub-issue"))).toBe(true);
  });

  it("withholds a sub-issue blocked by an open sibling (parent carries factory label) and runs when closed", async () => {
    const { runner, calls } = makeFakeGh({
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          sub_issues_summary: { total: 3 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Step 1",
            state: "open",
            assignees: [],
            labels: [],
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 0 },
          },
          {
            id: 1002,
            number: 12,
            title: "Step 2 (blocked by open sibling 11)",
            state: "open",
            assignees: [],
            labels: [],
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 1 },
          },
          {
            id: 1003,
            number: 13,
            title: "Step 3 (blocked only by closed 9)",
            state: "open",
            assignees: [],
            labels: [],
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 1 },
          },
        ],
      },
      blockersByNumber: {
        12: [
          {
            id: 1001,
            number: 11,
            title: "Step 1",
            state: "open",
            labels: [],
            parent_issue_url: "https://api.github.com/repos/owner/repo/issues/10",
            author_association: "OWNER",
          },
        ],
        13: [
          {
            id: 999,
            number: 9,
            title: "Prior finished work",
            state: "closed",
            labels: [],
            author_association: "OWNER",
          },
        ],
      },
      parentByNumber: {
        11: {
          id: 1000,
          number: 10,
          title: "Epic",
          labels: [{ name: "factory" }],
          author_association: "OWNER",
        },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-11", "GH-13"]);
    // Step 2 was quietly withheld (no claim/comment/reassign)
    expect(calls.some((c) => c[0] === "issue" && c[1] === "comment")).toBe(false);
    expect(calls.some((c) => c[0] === "issue" && c[1] === "edit")).toBe(false);
  });

  it("claims, comments, and reassigns to human when blocked by an open out-of-scope issue", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 2000,
          number: 20,
          title: "Depends on external issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      blockersByNumber: {
        20: [
          {
            id: 3000,
            number: 30,
            title: "Human-only prerequisite",
            state: "open",
            labels: [{ name: "ops" }],
            parent_issue_url: null,
            author_association: "OWNER",
          },
        ],
      },
      ownershipByNumber: {
        20: { author: { login: "alice" }, assignees: [], labels: [{ name: "factory" }] },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
      humanAssignee: "lead-dev",
    });

    const items = await source.listEligible();
    expect(items).toEqual([]);

    const commentCall = calls.find((c) => c[0] === "issue" && c[1] === "comment");
    expect(commentCall?.[2]).toBe("20");
    expect(commentCall?.[4]).toContain("GH-30");
    expect(commentCall?.[4]).toContain("outside the factory's scope");

    const editCalls = calls.filter((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCalls).toHaveLength(2);
    // First edit: claim
    expect(editCalls[0]).toContain("--add-assignee");
    expect(editCalls[0]).toContain("factory-bot");
    expect(editCalls[0]).toContain("--add-label");
    expect(editCalls[0]).toContain("in-progress");
    // Second edit: reassignToHuman
    expect(editCalls[1]).toContain("--remove-assignee");
    expect(editCalls[1]).toContain("factory-bot");
    expect(editCalls[1]).toContain("--add-assignee");
    expect(editCalls[1]).toContain("lead-dev");
    expect(editCalls[1]).toContain("--remove-label");
    expect(editCalls[1]).toContain("in-progress");
  });

  it("treats issue as unblocked and warns once when blocked_by endpoint returns 404", async () => {
    const warnings: string[] = [];
    const { runner } = makeFakeGh({
      issues: [
        {
          id: 1,
          number: 1,
          title: "First",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          issue_dependencies_summary: { blocked_by: 1 },
        },
        {
          id: 2,
          number: 2,
          title: "Second",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      failOn: (args) => {
        if (args[0] === "api" && args[1]?.includes("/dependencies/blocked_by")) {
          return "gh: Not Found (HTTP 404)";
        }
        return undefined;
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      onWarn: (msg) => warnings.push(msg),
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-1", "GH-2"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("404/410");
  });

  it("escalates an out-of-scope blocked issue only once even when eligible.assignee is unset", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 2000,
          number: 20,
          title: "Label-only blocked issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      blockersByNumber: {
        20: [
          {
            id: 3000,
            number: 30,
            title: "External blocker",
            state: "open",
            labels: [],
            author_association: "OWNER",
          },
        ],
      },
      ownershipByNumber: {
        20: { author: { login: "factory-bot" }, assignees: [], labels: [{ name: "factory" }] },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
    });

    // First tick escalates once (out-of-scope notice + label-removal handback note).
    expect(await source.listEligible()).toEqual([]);
    const tick1Comments = calls.filter((c) => c[0] === "issue" && c[1] === "comment");
    expect(tick1Comments.filter((c) => c[4]?.includes("outside the factory's scope"))).toHaveLength(
      1,
    );
    expect(tick1Comments.filter((c) => c[4]?.includes("<!-- ghostrail:handback -->"))).toHaveLength(
      1,
    );
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "edit")).toHaveLength(2);

    // Second tick sees the existing ghostrail-marked notice and makes no edit/comment calls.
    calls.length = 0;
    expect(await source.listEligible()).toEqual([]);
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "comment")).toHaveLength(0);
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "edit")).toHaveLength(0);
  });

  it("does not misclassify non-404 errors on issue #404 or #410 as unsupported dependencies", async () => {
    const warnings: string[] = [];
    const { runner } = makeFakeGh({
      issues: [
        {
          id: 4040,
          number: 404,
          title: "Issue numbered 404",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      failOn: (args) => {
        if (args[0] === "api" && args[1]?.includes("/issues/404/dependencies/blocked_by")) {
          return "gh: API rate limit exceeded (HTTP 403)";
        }
        return undefined;
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      onWarn: (msg) => warnings.push(msg),
    });

    await expect(source.listEligible()).rejects.toThrow(/HTTP 403/);
    expect(warnings).toHaveLength(0);
  });

  it("treats cross-repo blockers as out-of-scope without querying the local repo parent endpoint", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 2000,
          number: 20,
          title: "Blocked across repos",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      blockersByNumber: {
        20: [
          {
            id: 9999,
            number: 11,
            title: "Upstream issue in another repo",
            state: "open",
            labels: [{ name: "factory" }],
            repository_url: "https://api.github.com/repos/other-org/other-repo",
            parent_issue_url: "https://api.github.com/repos/other-org/other-repo/issues/1",
            author_association: "OWNER",
          },
        ],
      },
      // Local issue #11 belongs to a factory-labeled epic; must NOT be queried for cross-repo blocker!
      parentByNumber: {
        11: {
          id: 1000,
          number: 10,
          title: "Local tagged epic",
          labels: [{ name: "factory" }],
          author_association: "OWNER",
        },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
    });

    expect(await source.listEligible()).toEqual([]);
    expect(calls.some((c) => c[0] === "api" && c[1]?.includes("/issues/11/parent"))).toBe(false);
    const commentCall = calls.find((c) => c[0] === "issue" && c[1] === "comment");
    expect(commentCall?.[4]).toContain("other-org/other-repo#11");
  });

  it("drops cross-repo sub-issues from both listEligible and listSubIssues without querying local blockers", async () => {
    const warnings: string[] = [];
    const { runner, calls } = makeFakeGh({
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 2 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 8888,
            number: 42,
            title: "Foreign sub-issue",
            state: "open",
            assignees: [],
            labels: [],
            repository_url: "https://api.github.com/repos/other-org/other-repo",
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 1 },
          },
          {
            id: 1001,
            number: 11,
            title: "Local sub-issue",
            state: "open",
            assignees: [],
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 0 },
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      onWarn: (msg) => warnings.push(msg),
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-11"]);
    expect(
      calls.some((c) => c[0] === "api" && c[1]?.includes("/issues/42/dependencies/blocked_by")),
    ).toBe(false);

    const subs = await source.listSubIssues({ id: "GH-10", title: "Epic" });
    expect(subs.map((i) => i.id)).toEqual(["GH-11"]);
    expect(warnings.some((w) => w.includes("cross-repository sub-issue"))).toBe(true);
  });

  it("closes the newly created orphan issue when attaching it as a sub-issue fails", async () => {
    const { runner, calls } = makeFakeGh({
      nextCreatedNumber: 77,
      nextCreatedDatabaseId: 7700,
      failOn: (args) => {
        if (
          args[0] === "api" &&
          args[2] === "POST" &&
          args[3] === "repos/owner/repo/issues/10/sub_issues"
        ) {
          return "gh: Unprocessable Entity: sub-issue limit reached (HTTP 422)";
        }
        return undefined;
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { labels: ["triage"] },
    });

    await expect(
      source.createSubIssue({ id: "GH-10", title: "Parent" }, { title: "Orphan candidate" }),
    ).rejects.toThrow(/sub-issue limit reached/);

    expect(calls).toContainEqual([
      "api",
      "--method",
      "PATCH",
      "repos/owner/repo/issues/77",
      "-f",
      "state=closed",
      "-f",
      "state_reason=not_planned",
    ]);
  });

  it("does not starve older unblocked issues when newer issues are blocked or escalated under maxItems = 1", async () => {
    const { runner } = makeFakeGh({
      issues: [
        {
          id: 600,
          number: 60,
          title: "Newer issue blocked by open in-scope sibling",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
        {
          id: 590,
          number: 59,
          title: "Newer issue blocked by out-of-scope issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
        {
          id: 500,
          number: 50,
          title: "Older ready issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 0 },
        },
        {
          id: 490,
          number: 49,
          title: "Second older ready issue (beyond maxItems)",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 0 },
        },
      ],
      blockersByNumber: {
        60: [
          {
            id: 500,
            number: 50,
            title: "Older ready issue",
            state: "open",
            labels: [{ name: "factory" }],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
        59: [
          {
            id: 999,
            number: 99,
            title: "Out-of-scope blocker",
            state: "open",
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
      maxItems: 1,
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-50"]);
  });

  it("keeps viewer assigned and preserves labels on single-account out-of-scope escalation under assignee 'unassigned'", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "maintainer",
      issues: [
        {
          id: 2000,
          number: 20,
          title: "Blocked top-level issue",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 0 },
          issue_dependencies_summary: { blocked_by: 1 },
        },
      ],
      blockersByNumber: {
        20: [
          {
            id: 3000,
            number: 30,
            title: "External blocker",
            state: "open",
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
      },
      ownershipByNumber: {
        20: { author: { login: "maintainer" }, assignees: [], labels: [{ name: "factory" }] },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
      humanAssignee: "maintainer",
    });

    expect(await source.listEligible()).toEqual([]);

    const editCalls = calls.filter((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCalls).toHaveLength(2);
    expect(editCalls[1]).not.toContain("--remove-assignee");
    expect(editCalls[1]).not.toContain("factory");
    expect(editCalls[1]).toContain("--remove-label");
    expect(editCalls[1]).toContain("in-progress");
  });

  it("preserves in-scope blocker status for dependent top-level issue B when issue A is handed back in single-account mode", async () => {
    const stateByNumber = new Map<
      number,
      {
        assignees: string[];
        labels: string[];
      }
    >([
      [20, { assignees: [], labels: ["factory"] }],
      [21, { assignees: [], labels: ["factory"] }],
    ]);
    const calls: string[][] = [];

    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[1] === "user") {
        return { exitCode: 0, stdout: "maintainer\n", stderr: "" };
      }
      if (
        argv[0] === "api" &&
        argv[1]?.startsWith("repos/owner/repo/issues/21/dependencies/blocked_by")
      ) {
        const issueA = stateByNumber.get(20);
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 2000,
              number: 20,
              title: "Issue A",
              state: "open",
              labels: (issueA?.labels ?? []).map((name) => ({ name })),
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues?")) {
        const list = [
          {
            id: 2000,
            number: 20,
            title: "Issue A",
            state: "open",
            assignees: (stateByNumber.get(20)?.assignees ?? []).map((login) => ({ login })),
            labels: (stateByNumber.get(20)?.labels ?? []).map((name) => ({ name })),
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            sub_issues_summary: { total: 0 },
            issue_dependencies_summary: { blocked_by: 0 },
          },
          {
            id: 2001,
            number: 21,
            title: "Issue B (blocked by A)",
            state: "open",
            assignees: (stateByNumber.get(21)?.assignees ?? []).map((login) => ({ login })),
            labels: (stateByNumber.get(21)?.labels ?? []).map((name) => ({ name })),
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            sub_issues_summary: { total: 0 },
            issue_dependencies_summary: { blocked_by: 1 },
          },
        ].filter(
          (issue) => issue.assignees.length === 0 && issue.labels.some((l) => l.name === "factory"),
        );
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }
      if (argv[0] === "issue" && argv[1] === "view") {
        const num = Number(argv[2]);
        const current = stateByNumber.get(num);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            author: { login: "maintainer" },
            assignees: (current?.assignees ?? []).map((login) => ({ login })),
            labels: (current?.labels ?? []).map((name) => ({ name })),
          }),
          stderr: "",
        };
      }
      if (argv[0] === "issue" && argv[1] === "edit") {
        const num = Number(argv[2]);
        const current = stateByNumber.get(num);
        if (current !== undefined) {
          for (let i = 3; i < argv.length; i += 1) {
            const flag = argv[i];
            const val = argv[i + 1];
            if (val === undefined) continue;
            if (flag === "--add-assignee") {
              if (!current.assignees.includes(val)) current.assignees.push(val);
              i += 1;
            } else if (flag === "--remove-assignee") {
              current.assignees = current.assignees.filter((login) => login !== val);
              i += 1;
            } else if (flag === "--add-label") {
              if (!current.labels.includes(val)) current.labels.push(val);
              i += 1;
            } else if (flag === "--remove-label") {
              current.labels = current.labels.filter((name) => name !== val);
              i += 1;
            } else if (flag === "--repo") {
              i += 1;
            }
          }
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
      humanAssignee: "maintainer",
    });

    // Tick 1: A is workable, B waits quietly behind A.
    expect((await source.listEligible()).map((i) => i.id)).toEqual(["GH-20"]);
    expect(await source.claim({ id: "GH-20", title: "Issue A" })).toBe(true);
    await source.reassignToHuman({ id: "GH-20", title: "Issue A" });

    // A stays assigned to maintainer and keeps its factory label so B still sees A in scope.
    expect(stateByNumber.get(20)).toEqual({ assignees: ["maintainer"], labels: ["factory"] });

    // Tick 2: neither A nor B is workable, and B gets no out-of-scope comment and keeps factory.
    calls.length = 0;
    expect(await source.listEligible()).toEqual([]);
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "comment")).toHaveLength(0);
    expect(stateByNumber.get(21)).toEqual({ assignees: [], labels: ["factory"] });
  });

  it("keeps dependent issue B waiting quietly without stripping its label when blocker A is handed back on a label-only queue", async () => {
    const stateByNumber = new Map<
      number,
      {
        assignees: string[];
        labels: string[];
        comments: Array<{
          author: { login: string };
          body: string;
          createdAt: string;
          authorAssociation: string;
        }>;
      }
    >([
      [20, { assignees: [], labels: ["factory"], comments: [] }],
      [21, { assignees: [], labels: ["factory"], comments: [] }],
    ]);
    const calls: string[][] = [];

    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[1] === "user") {
        return { exitCode: 0, stdout: "maintainer\n", stderr: "" };
      }
      if (
        argv[0] === "api" &&
        argv[1]?.startsWith("repos/owner/repo/issues/21/dependencies/blocked_by")
      ) {
        const issueA = stateByNumber.get(20);
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 2000,
              number: 20,
              title: "Issue A",
              state: "open",
              labels: (issueA?.labels ?? []).map((name) => ({ name })),
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues?")) {
        const list = [
          {
            id: 2000,
            number: 20,
            title: "Issue A",
            state: "open",
            assignees: (stateByNumber.get(20)?.assignees ?? []).map((login) => ({ login })),
            labels: (stateByNumber.get(20)?.labels ?? []).map((name) => ({ name })),
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            sub_issues_summary: { total: 0 },
            issue_dependencies_summary: { blocked_by: 0 },
          },
          {
            id: 2001,
            number: 21,
            title: "Issue B (blocked by A)",
            state: "open",
            assignees: (stateByNumber.get(21)?.assignees ?? []).map((login) => ({ login })),
            labels: (stateByNumber.get(21)?.labels ?? []).map((name) => ({ name })),
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            sub_issues_summary: { total: 0 },
            issue_dependencies_summary: { blocked_by: 1 },
          },
        ].filter((issue) => issue.labels.some((l) => l.name === "factory"));
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }
      if (argv[0] === "issue" && argv[1] === "view") {
        const num = Number(argv[2]);
        const current = stateByNumber.get(num);
        const jsonIdx = argv.indexOf("--json");
        const fields = jsonIdx >= 0 ? argv[jsonIdx + 1] : "";
        if (fields === "comments") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ comments: current?.comments ?? [] }),
            stderr: "",
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            author: { login: "maintainer" },
            assignees: (current?.assignees ?? []).map((login) => ({ login })),
            labels: (current?.labels ?? []).map((name) => ({ name })),
          }),
          stderr: "",
        };
      }
      if (argv[0] === "issue" && argv[1] === "comment") {
        const num = Number(argv[2]);
        const bodyIdx = argv.indexOf("--body");
        const body = bodyIdx >= 0 ? (argv[bodyIdx + 1] ?? "") : "";
        stateByNumber.get(num)?.comments.push({
          author: { login: "maintainer" },
          body,
          createdAt: "2026-12-12T00:00:00Z",
          authorAssociation: "OWNER",
        });
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (argv[0] === "issue" && argv[1] === "edit") {
        const num = Number(argv[2]);
        const current = stateByNumber.get(num);
        if (current !== undefined) {
          for (let i = 3; i < argv.length; i += 1) {
            const flag = argv[i];
            const val = argv[i + 1];
            if (val === undefined) continue;
            if (flag === "--add-assignee") {
              if (!current.assignees.includes(val)) current.assignees.push(val);
              i += 1;
            } else if (flag === "--remove-assignee") {
              current.assignees = current.assignees.filter((login) => login !== val);
              i += 1;
            } else if (flag === "--add-label") {
              if (!current.labels.includes(val)) current.labels.push(val);
              i += 1;
            } else if (flag === "--remove-label") {
              current.labels = current.labels.filter((name) => name !== val);
              i += 1;
            } else if (flag === "--repo") {
              i += 1;
            }
          }
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
      inProgressLabel: "in-progress",
      humanAssignee: "maintainer",
    });

    // Tick 1: A is claimed, posts a Ghostrail blocked comment, and is handed back (stripping factory).
    expect((await source.listEligible()).map((i) => i.id)).toEqual(["GH-20"]);
    expect(await source.claim({ id: "GH-20", title: "Issue A" })).toBe(true);
    await source.comment({ id: "GH-20", title: "Issue A" }, "Need clarification on API shape.");
    await source.reassignToHuman({ id: "GH-20", title: "Issue A" });
    expect(stateByNumber.get(20)?.labels).toEqual([]);

    // Tick 2: A is out of the queue, B sees A's handback marker comment as in scope,
    // gets no out-of-scope comment, and keeps its factory label.
    calls.length = 0;
    expect(await source.listEligible()).toEqual([]);
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "comment")).toHaveLength(0);
    expect(stateByNumber.get(21)?.labels).toEqual(["factory"]);
  });

  it("still escalates dependent issue B when unlabeled blocker Z only has a generic failed-run Ghostrail comment", async () => {
    const calls: string[][] = [];
    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[1] === "user") {
        return { exitCode: 0, stdout: "factory-bot\n", stderr: "" };
      }
      if (
        argv[0] === "api" &&
        argv[1]?.startsWith("repos/owner/repo/issues/21/dependencies/blocked_by")
      ) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 3000,
              number: 30,
              title: "Manually unlabeled blocker Z",
              state: "open",
              labels: [],
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues?")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 2001,
              number: 21,
              title: "Issue B (blocked by Z)",
              state: "open",
              assignees: [],
              labels: [{ name: "factory" }],
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
              sub_issues_summary: { total: 0 },
              issue_dependencies_summary: { blocked_by: 1 },
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "issue" && argv[1] === "view") {
        const num = Number(argv[2]);
        const jsonIdx = argv.indexOf("--json");
        const fields = jsonIdx >= 0 ? argv[jsonIdx + 1] : "";
        if (fields === "comments") {
          const comments =
            num === 30
              ? [
                  {
                    author: { login: "factory-bot" },
                    authorAssociation: "COLLABORATOR",
                    body: `Gate failed on prior attempt.\n\n${GHOSTRAIL_MARKER}`,
                    createdAt: "2026-12-12T00:00:00Z",
                  },
                ]
              : [];
          return { exitCode: 0, stdout: JSON.stringify({ comments }), stderr: "" };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            author: { login: "alice" },
            assignees: [],
            labels: [{ name: "factory" }],
          }),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      humanAssignee: "alice",
    });

    expect(await source.listEligible()).toEqual([]);
    const commentCall = calls.find((c) => c[0] === "issue" && c[1] === "comment");
    expect(commentCall?.[2]).toBe("21");
    expect(commentCall?.[4]).toContain("GH-30");
    expect(commentCall?.[4]).toContain("outside the factory's scope");
  });

  it("prevents re-running an epic sub-issue that carries its own factory label after single-account handback", async () => {
    const childState = { assignees: [] as string[], labels: ["factory"] };

    const runner: GhRunner = async (args) => {
      const argv = [...args];
      if (argv[0] === "api" && argv[1] === "user") {
        return { exitCode: 0, stdout: "maintainer\n", stderr: "" };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues/10/sub_issues")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 1001,
              number: 11,
              title: "Labeled epic sub-issue",
              state: "open",
              assignees: childState.assignees.map((login) => ({ login })),
              labels: childState.labels.map((name) => ({ name })),
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues?")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 1000,
              number: 10,
              title: "Epic",
              state: "open",
              assignees: [],
              labels: [{ name: "factory" }],
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
              sub_issues_summary: { total: 1 },
            },
          ]),
          stderr: "",
        };
      }
      if (argv[0] === "issue" && argv[1] === "view") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            author: { login: "maintainer" },
            assignees: childState.assignees.map((login) => ({ login })),
            labels: childState.labels.map((name) => ({ name })),
          }),
          stderr: "",
        };
      }
      if (argv[0] === "issue" && argv[1] === "edit") {
        for (let i = 3; i < argv.length; i += 1) {
          const flag = argv[i];
          const val = argv[i + 1];
          if (val === undefined) continue;
          if (flag === "--add-assignee") {
            if (!childState.assignees.includes(val)) childState.assignees.push(val);
            i += 1;
          } else if (flag === "--remove-assignee") {
            childState.assignees = childState.assignees.filter((login) => login !== val);
            i += 1;
          } else if (flag === "--add-label") {
            if (!childState.labels.includes(val)) childState.labels.push(val);
            i += 1;
          } else if (flag === "--remove-label") {
            childState.labels = childState.labels.filter((name) => name !== val);
            i += 1;
          } else if (flag === "--repo") {
            i += 1;
          }
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
      humanAssignee: "maintainer",
    });

    // Tick 1: sub-issue #11 is eligible, gets claimed, then handed back.
    expect((await source.listEligible()).map((i) => i.id)).toEqual(["GH-11"]);
    expect(await source.claim({ id: "GH-11", title: "Labeled epic sub-issue" })).toBe(true);
    await source.reassignToHuman({ id: "GH-11", title: "Labeled epic sub-issue" });

    // Sub-issue #11 stays assigned to maintainer without in-progress, so Tick 2 skips it.
    expect(childState).toEqual({ assignees: ["maintainer"], labels: ["factory"] });
    expect(await source.listEligible()).toEqual([]);
  });

  it("keeps viewer assigned on single-account out-of-scope escalation for epic sub-issues under assignee 'unassigned'", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "maintainer",
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 1 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Blocked sub-issue",
            state: "open",
            assignees: [],
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 1 },
          },
        ],
      },
      blockersByNumber: {
        11: [
          {
            id: 3000,
            number: 30,
            title: "External blocker",
            state: "open",
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
      },
      ownershipByNumber: {
        11: { author: { login: "maintainer" }, assignees: [], labels: [] },
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
      humanAssignee: "maintainer",
    });

    expect(await source.listEligible()).toEqual([]);

    const editCalls = calls.filter((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCalls).toHaveLength(2);
    // Second edit is reassignToHuman: keeps maintainer assigned and removes in-progress label.
    expect(editCalls[1]).not.toContain("--remove-assignee");
    expect(editCalls[1]).toContain("--remove-label");
    expect(editCalls[1]).toContain("in-progress");
  });

  it("skips epic sub-issues carrying inProgressLabel without starving siblings or querying their blockers", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 2 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "In-progress sub-issue",
            state: "open",
            assignees: [{ login: "factory-bot" }],
            labels: [{ name: "in-progress" }],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 1 },
          },
          {
            id: 1002,
            number: 12,
            title: "Ready sibling sub-issue",
            state: "open",
            assignees: [{ login: "factory-bot" }],
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
            issue_dependencies_summary: { blocked_by: 0 },
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
      inProgressLabel: "in-progress",
      maxItems: 1,
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-12"]);
    expect(
      calls.some((c) => c[0] === "api" && c[1]?.includes("/issues/11/dependencies/blocked_by")),
    ).toBe(false);
  });

  it("never returns the parent epic when all of its sub-issues carry inProgressLabel", async () => {
    const { runner } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Epic with only in-progress child",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 1 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Only child, currently in progress",
            state: "open",
            assignees: [{ login: "factory-bot" }],
            labels: [{ name: "in-progress" }],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
      inProgressLabel: "in-progress",
    });

    expect(await source.listEligible()).toEqual([]);
  });

  it("returns a recurring parent issue directly even when it has open cycle sub-issues", async () => {
    const { runner, calls } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 1000,
          number: 10,
          title: "Weekly provider freshness check #weekly",
          body: "Check all providers",
          state: "open",
          assignees: [],
          labels: [{ name: "factory" }],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
          sub_issues_summary: { total: 1 },
        },
      ],
      subIssuesByParent: {
        10: [
          {
            id: 1001,
            number: 11,
            title: "Weekly provider freshness check (2026-12-20)",
            body: "Check all providers\n\n<!-- ghostrail:cycle key=initial -->",
            state: "open",
            assignees: [],
            labels: [],
            repository_url: "https://api.github.com/repos/owner/repo",
            author_association: "OWNER",
          },
        ],
      },
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-10"]);
    expect(calls.some((c) => c[0] === "api" && c[1]?.includes("/issues/10/sub_issues"))).toBe(
      false,
    );
  });

  it("skips top-level open cycle child sub-issues even when eligible.labels is empty", async () => {
    const { runner } = makeFakeGh({
      viewer: "factory-bot",
      issues: [
        {
          id: 1001,
          number: 11,
          title: "Weekly provider freshness check (2026-12-27)",
          body: "Check all providers\n\n<!-- ghostrail:cycle key=20261227-1430 -->",
          state: "open",
          assignees: [],
          labels: [],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
        },
        {
          id: 1002,
          number: 12,
          title: "Normal task",
          state: "open",
          assignees: [],
          labels: [],
          repository_url: "https://api.github.com/repos/owner/repo",
          author_association: "OWNER",
        },
      ],
    });

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: [] },
    });

    const items = await source.listEligible();
    expect(items.map((i) => i.id)).toEqual(["GH-12"]);
  });

  it("detaches the oldest closed cycle sub-issue and retries attach when GitHub returns a 422 sub-issue cap error", async () => {
    const calls: string[][] = [];
    let attachAttempts = 0;
    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[2] === "POST" && argv[3] === "repos/owner/repo/issues") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9999,
            number: 150,
            title: "Daily check (2026-12-27)",
            html_url: "https://github.com/owner/repo/issues/150",
            state: "open",
            author_association: "OWNER",
          }),
          stderr: "",
        };
      }
      if (
        argv[0] === "api" &&
        argv[2] === "POST" &&
        argv[3] === "repos/owner/repo/issues/10/sub_issues"
      ) {
        attachAttempts += 1;
        if (attachAttempts === 1) {
          return {
            exitCode: 1,
            stdout: "",
            stderr:
              "gh: Validation Failed (HTTP 422): Parent issue has reached the sub-issue limit",
          };
        }
        return { exitCode: 0, stdout: "{}", stderr: "" };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues/10/sub_issues")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 5002,
              number: 22,
              title: "Daily check (2026-12-02)",
              body: "<!-- ghostrail:cycle key=20261202-0000 -->",
              state: "closed",
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
            {
              id: 5001,
              number: 21,
              title: "Daily check (2026-12-01)",
              body: "<!-- ghostrail:cycle key=initial -->",
              state: "closed",
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      if (
        argv[0] === "api" &&
        argv[2] === "DELETE" &&
        argv[3] === "repos/owner/repo/issues/10/sub_issue"
      ) {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
    });

    const created = await source.createSubIssue(
      { id: "GH-10", title: "Daily check #daily" },
      {
        title: "Daily check (2026-12-27)",
        description: "<!-- ghostrail:cycle key=20261227-0000 -->",
      },
    );

    expect(created.id).toBe("GH-150");
    expect(attachAttempts).toBe(2);
    const deleteCall = calls.find(
      (c) => c[0] === "api" && c[2] === "DELETE" && c[3] === "repos/owner/repo/issues/10/sub_issue",
    );
    expect(deleteCall).toContain("sub_issue_id=5001");
  });

  it("does not detach closed sub-issues or throw SubIssueLimitError when attach fails with HTTP 502", async () => {
    const calls: string[][] = [];
    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[2] === "POST" && argv[3] === "repos/owner/repo/issues") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9999,
            number: 151,
            title: "Daily check (2026-12-27)",
            html_url: "https://github.com/owner/repo/issues/151",
            state: "open",
            author_association: "OWNER",
          }),
          stderr: "",
        };
      }
      if (
        argv[0] === "api" &&
        argv[2] === "POST" &&
        argv[3] === "repos/owner/repo/issues/10/sub_issues"
      ) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "gh: Bad Gateway (HTTP 502)",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
    });

    await expect(
      source.createSubIssue(
        { id: "GH-10", title: "Daily check #daily" },
        { title: "Daily check (2026-12-27)" },
      ),
    ).rejects.toMatchObject({ name: "Error" });

    expect(calls.some((c) => c[2] === "DELETE")).toBe(false);
  });

  it("throws SubIssueLimitError when HTTP 422 sub-issue cap is hit and no closed cycle sub-issue exists to detach", async () => {
    const calls: string[][] = [];
    const runner: GhRunner = async (args) => {
      const argv = [...args];
      calls.push(argv);
      if (argv[0] === "api" && argv[2] === "POST" && argv[3] === "repos/owner/repo/issues") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9999,
            number: 152,
            title: "Daily check (2026-12-27)",
            html_url: "https://github.com/owner/repo/issues/152",
            state: "open",
            author_association: "OWNER",
          }),
          stderr: "",
        };
      }
      if (
        argv[0] === "api" &&
        argv[2] === "POST" &&
        argv[3] === "repos/owner/repo/issues/10/sub_issues"
      ) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "gh: Validation Failed (HTTP 422): Parent issue has reached the sub-issue limit",
        };
      }
      if (argv[0] === "api" && argv[1]?.startsWith("repos/owner/repo/issues/10/sub_issues")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 5001,
              number: 21,
              title: "Daily check (2026-12-01)",
              body: "<!-- ghostrail:cycle key=initial -->",
              state: "open",
              repository_url: "https://api.github.com/repos/owner/repo",
              author_association: "OWNER",
            },
          ]),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const source = new GitHubIssuesSource(runner, {
      repo: "owner/repo",
      eligible: { state: "open", labels: ["factory"] },
    });

    await expect(
      source.createSubIssue(
        { id: "GH-10", title: "Daily check #daily" },
        { title: "Daily check (2026-12-27)" },
      ),
    ).rejects.toMatchObject({ name: "SubIssueLimitError" });

    // Orphan issue was still closed as not_planned.
    expect(
      calls.some(
        (c) => c[0] === "api" && c[2] === "PATCH" && c[3] === "repos/owner/repo/issues/152",
      ),
    ).toBe(true);
  });
});

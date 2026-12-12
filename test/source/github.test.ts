import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";
import type { WorkItem } from "../../src/loop/ports.js";
import {
  isDue,
  lastScheduledAt,
  parseRecurrence,
  recurrenceComment,
} from "../../src/loop/recurrence.js";
import type { GhRunner } from "../../src/publish/gh.js";
import { GHOSTRAIL_MARKER } from "../../src/publish/githost.js";
import {
  GitHubIssuesSource,
  formatIssueId,
  ghIssueListArgs,
  ghIssuesApiEndpoint,
  normalizeIssueState,
  parseGitHubComments,
  parseGitHubIssues,
  parseIssueNumber,
  parseIssueOwnership,
  parseViewerLogin,
} from "../../src/source/github.js";

interface FakeGhOptions {
  viewer?: string;
  listPayload?: unknown;
  listPages?: Record<number, unknown[]>;
  ownershipByNumber?: Record<
    number,
    {
      author?: { login: string };
      assignees?: Array<{ login: string }>;
      labels?: Array<{ name: string }>;
    }
  >;
  commentsByNumber?: Record<
    number,
    Array<{
      author?: { login?: string } | null;
      body: string;
      createdAt: string;
      authorAssociation?: string;
    }>
  >;
  failOn?: (args: readonly string[]) => string | undefined;
}

function makeFakeGh(opts: FakeGhOptions = {}): {
  runner: GhRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const viewer = opts.viewer ?? "ghostrail-bot";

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

    if (argv[0] === "api" && typeof argv[1] === "string") {
      const issuesListMatch = /^repos\/.+\/issues(?:\?(.*))?$/.exec(argv[1]);
      if (issuesListMatch !== null) {
        const params = new URLSearchParams(issuesListMatch[1] ?? "");
        const page = Number(params.get("page") ?? "1");
        if (opts.listPages !== undefined) {
          return { exitCode: 0, stdout: JSON.stringify(opts.listPages[page] ?? []), stderr: "" };
        }
        const payload = page === 1 ? (opts.listPayload ?? []) : [];
        return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
      }
    }

    if (argv[0] === "issue" && argv[1] === "list") {
      return { exitCode: 0, stdout: JSON.stringify(opts.listPayload ?? []), stderr: "" };
    }

    if (argv[0] === "issue" && argv[1] === "view") {
      const issueNumber = Number(argv[2]);
      const jsonIdx = argv.indexOf("--json");
      const fields = jsonIdx >= 0 ? argv[jsonIdx + 1] : "";
      if (fields === "comments") {
        const comments = opts.commentsByNumber?.[issueNumber] ?? [];
        return { exitCode: 0, stdout: JSON.stringify({ comments }), stderr: "" };
      }
      const ownership = opts.ownershipByNumber?.[issueNumber] ?? {
        author: { login: "alice" },
        assignees: [],
        labels: [],
      };
      return { exitCode: 0, stdout: JSON.stringify(ownership), stderr: "" };
    }

    if (argv[0] === "issue" && (argv[1] === "edit" || argv[1] === "comment")) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    return { exitCode: 1, stdout: "", stderr: `unexpected gh args: ${argv.join(" ")}` };
  };

  return { runner, calls };
}

describe("GitHub Issues pure helpers", () => {
  it("formats and parses issue numbers across common forms", () => {
    expect(formatIssueId(42)).toBe("GH-42");
    expect(parseIssueNumber("GH-42")).toBe(42);
    expect(parseIssueNumber("gh-7")).toBe(7);
    expect(parseIssueNumber("#123")).toBe(123);
    expect(parseIssueNumber(" 99 ")).toBe(99);
  });

  it("rejects invalid issue ids", () => {
    for (const bad of ["", "0", "-5", "TJ-12", "GH-0", "GH-abc", "#"]) {
      expect(() => parseIssueNumber(bad)).toThrow(/invalid issue id/i);
    }
  });

  it("normalizes issue states to open, closed, or all", () => {
    expect(normalizeIssueState(undefined)).toBe("open");
    expect(normalizeIssueState("open")).toBe("open");
    expect(normalizeIssueState("CLOSED")).toBe("closed");
    expect(normalizeIssueState("all")).toBe("all");
    expect(normalizeIssueState("Todo")).toBe("open");
  });

  it("builds gh issue list args for labels, state, limit, and assignee", () => {
    expect(ghIssueListArgs({ labels: ["factory", "bug"], assignee: "unassigned" }, 10)).toEqual([
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "10",
      "--json",
      "number,title,url,body,assignees,labels",
      "--label",
      "factory",
      "--label",
      "bug",
      "--search",
      "no:assignee",
    ]);

    expect(ghIssueListArgs({ state: "closed", labels: [], assignee: "me" }, 5)).toEqual([
      "issue",
      "list",
      "--state",
      "closed",
      "--limit",
      "5",
      "--json",
      "number,title,url,body,assignees,labels",
      "--assignee",
      "@me",
    ]);

    expect(ghIssueListArgs({ labels: ["auto"], assignee: "octocat" }, 20)).toEqual([
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "20",
      "--json",
      "number,title,url,body,assignees,labels",
      "--label",
      "auto",
      "--assignee",
      "octocat",
    ]);
  });

  it("parses issue lists and skips malformed entries", () => {
    const raw = JSON.stringify([
      {
        number: 12,
        title: "Fix crash",
        url: "https://github.com/o/r/issues/12",
        body: "  Steps to reproduce  ",
        assignees: [{ login: "alice" }],
        labels: [{ name: "factory" }],
      },
      {
        number: 13,
        title: "Blank body",
        body: "   \n  ",
      },
      { number: 0, title: "Invalid number" },
      { number: "14", title: "Wrong type" },
      null,
    ]);
    expect(parseGitHubIssues(raw)).toEqual([
      {
        number: 12,
        title: "Fix crash",
        url: "https://github.com/o/r/issues/12",
        body: "Steps to reproduce",
        assignees: ["alice"],
        labels: ["factory"],
      },
      {
        number: 13,
        title: "Blank body",
        assignees: [],
        labels: [],
      },
    ]);
    expect(parseGitHubIssues("not json")).toEqual([]);
    expect(parseGitHubIssues("{}")).toEqual([]);
  });

  it("filters untrusted authorAssociation values in parseGitHubIssues", () => {
    const raw = JSON.stringify([
      { number: 1, title: "Owner issue", authorAssociation: "OWNER" },
      { number: 2, title: "Member issue", authorAssociation: "MEMBER" },
      { number: 3, title: "Collaborator issue", authorAssociation: "COLLABORATOR" },
      { number: 4, title: "Lowercase member", authorAssociation: "member" },
      { number: 5, title: "Omitted association" },
      { number: 6, title: "External none", authorAssociation: "NONE" },
      { number: 7, title: "First timer", authorAssociation: "FIRST_TIME_CONTRIBUTOR" },
      { number: 8, title: "External contributor", authorAssociation: "CONTRIBUTOR" },
      { number: 9, title: "Mannequin", authorAssociation: "MANNEQUIN" },
    ]);

    expect(parseGitHubIssues(raw).map((issue) => issue.number)).toEqual([1, 2, 3, 4, 5]);
  });

  it("parses comments with fallback author and tolerates malformed payloads", () => {
    const raw = JSON.stringify({
      comments: [
        { author: { login: "alice" }, body: "First", createdAt: "2026-01-01T00:00:00Z" },
        { author: null, body: "Ghost", createdAt: "2026-01-02T00:00:00Z" },
        { body: 123, createdAt: "2026-01-03T00:00:00Z" },
      ],
    });
    expect(parseGitHubComments(raw)).toEqual([
      { author: "alice", body: "First", createdAt: "2026-01-01T00:00:00Z" },
      { author: "unknown", body: "Ghost", createdAt: "2026-01-02T00:00:00Z" },
    ]);
    expect(parseGitHubComments("bad")).toEqual([]);
  });

  it("filters untrusted authorAssociation values in parseGitHubComments", () => {
    const raw = JSON.stringify({
      comments: [
        {
          author: { login: "owner-user" },
          body: "From owner",
          createdAt: "2026-01-01T00:00:00Z",
          authorAssociation: "OWNER",
        },
        {
          author: { login: "member-user" },
          body: "From member",
          createdAt: "2026-01-02T00:00:00Z",
          authorAssociation: "MEMBER",
        },
        {
          author: { login: "collab-user" },
          body: "From collaborator",
          createdAt: "2026-01-03T00:00:00Z",
          authorAssociation: "COLLABORATOR",
        },
        {
          author: { login: "lower-collab" },
          body: "Lowercase collaborator",
          createdAt: "2026-01-04T00:00:00Z",
          authorAssociation: "collaborator",
        },
        {
          author: { login: "legacy-fixture" },
          body: "Omitted association",
          createdAt: "2026-01-05T00:00:00Z",
        },
        {
          author: { login: "external-none" },
          body: "Untrusted none",
          createdAt: "2026-01-06T00:00:00Z",
          authorAssociation: "NONE",
        },
        {
          author: { login: "first-timer" },
          body: "Untrusted first time",
          createdAt: "2026-01-07T00:00:00Z",
          authorAssociation: "FIRST_TIME_CONTRIBUTOR",
        },
        {
          author: { login: "ext-contrib" },
          body: "Untrusted contributor",
          createdAt: "2026-01-08T00:00:00Z",
          authorAssociation: "CONTRIBUTOR",
        },
        {
          author: { login: "mannequin" },
          body: "Untrusted mannequin",
          createdAt: "2026-01-09T00:00:00Z",
          authorAssociation: "MANNEQUIN",
        },
      ],
    });

    expect(parseGitHubComments(raw).map((comment) => comment.author)).toEqual([
      "owner-user",
      "member-user",
      "collab-user",
      "lower-collab",
      "legacy-fixture",
    ]);
  });

  it("parses issue ownership and viewer login safely", () => {
    expect(
      parseIssueOwnership(
        JSON.stringify({
          author: { login: "alice" },
          assignees: [{ login: "bob" }],
          labels: [{ name: "in-progress" }],
        }),
      ),
    ).toEqual({ author: "alice", assignees: ["bob"], labels: ["in-progress"] });
    expect(parseIssueOwnership("not-json")).toEqual({ assignees: [], labels: [] });

    expect(parseViewerLogin("ghostrail-bot\n")).toBe("ghostrail-bot");
    expect(parseViewerLogin('{"login":"bot-user"}')).toBe("bot-user");
    expect(parseViewerLogin("   ")).toBeUndefined();
    expect(parseViewerLogin("{bad")).toBeUndefined();
  });

  it("builds gh api issues endpoints for state, labels, page, and assignee modes", () => {
    expect(
      ghIssuesApiEndpoint("o/r", { labels: ["factory", "bug"], assignee: "unassigned" }, 1, 100),
    ).toBe("repos/o/r/issues?state=open&per_page=100&page=1&labels=factory%2Cbug&assignee=none");

    expect(
      ghIssuesApiEndpoint(
        "{owner}/{repo}",
        { state: "closed", labels: [], assignee: "me" },
        2,
        100,
        "factory-bot",
      ),
    ).toBe("repos/{owner}/{repo}/issues?state=closed&per_page=100&page=2&assignee=factory-bot");

    expect(ghIssuesApiEndpoint("o/r", { labels: ["auto"], assignee: "octocat" }, 1, 100)).toBe(
      "repos/o/r/issues?state=open&per_page=100&page=1&labels=auto&assignee=octocat",
    );
  });
});

describe("GitHubIssuesSource.listEligible", () => {
  it("lists eligible issues mapped to WorkItem[] via gh api and scopes to repo", async () => {
    const fake = makeFakeGh({
      listPayload: [
        {
          number: 42,
          title: "Add dark mode",
          html_url: "https://github.com/o/r/issues/42",
          url: "https://api.github.com/repos/o/r/issues/42",
          body: "Please add dark mode.",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
        },
        {
          number: 43,
          title: "No body issue",
          html_url: "https://github.com/o/r/issues/43",
          body: "   ",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "MEMBER",
        },
        {
          number: 44,
          title: "Open pull request",
          html_url: "https://github.com/o/r/pull/44",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
          pull_request: { url: "https://api.github.com/repos/o/r/pulls/44" },
        },
      ],
    });
    const warnings: string[] = [];
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
      maxItems: 5,
      onWarn: (message) => warnings.push(message),
    });

    const items = await source.listEligible();

    expect(items).toEqual([
      {
        id: "GH-42",
        title: "Add dark mode",
        url: "https://github.com/o/r/issues/42",
        description: "Please add dark mode.",
      },
      {
        id: "GH-43",
        title: "No body issue",
        url: "https://github.com/o/r/issues/43",
      },
    ]);
    expect(warnings).toEqual([]);
    expect(fake.calls).toEqual([
      ["api", "repos/o/r/issues?state=open&per_page=100&page=1&labels=factory&assignee=none"],
    ]);
  });

  it("defensively filters out assigned issues when assignee is unassigned", async () => {
    const fake = makeFakeGh({
      listPayload: [
        { number: 1, title: "Open", assignees: [], author_association: "OWNER" },
        {
          number: 2,
          title: "Already taken",
          assignees: [{ login: "someone" }],
          author_association: "OWNER",
        },
      ],
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
      onWarn: () => {},
    });

    const items = await source.listEligible();
    expect(items).toEqual([{ id: "GH-1", title: "Open" }]);
  });

  it("does not starve older trusted issues when newest maxItems issues are from untrusted authors", async () => {
    const fake = makeFakeGh({
      listPayload: [
        {
          number: 204,
          title: "External spam 1",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "NONE",
        },
        {
          number: 203,
          title: "External spam 2",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "NONE",
        },
        {
          number: 202,
          title: "External spam 3",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "NONE",
        },
        {
          number: 201,
          title: "Trusted older issue",
          html_url: "https://github.com/o/r/issues/201",
          body: "Fix the real bug.",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "MEMBER",
        },
      ],
    });
    const warnings: string[] = [];
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
      maxItems: 3,
      onWarn: (message) => warnings.push(message),
    });

    const items = await source.listEligible();

    expect(items).toEqual([
      {
        id: "GH-201",
        title: "Trusted older issue",
        url: "https://github.com/o/r/issues/201",
        description: "Fix the real bug.",
      },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("3");
    expect(warnings[0]).toMatch(/untrusted author_association/i);
  });

  it("paginates across pages until maxItems trusted issues are collected", async () => {
    const page1 = Array.from({ length: 100 }, (_, index) => ({
      number: 1000 - index,
      title: `Untrusted #${1000 - index}`,
      assignees: [],
      labels: [{ name: "factory" }],
      author_association: "CONTRIBUTOR",
    }));
    const page2 = [
      {
        number: 500,
        title: "Trusted on page 2",
        assignees: [],
        labels: [{ name: "factory" }],
        author_association: "COLLABORATOR",
      },
      {
        number: 499,
        title: "Second trusted on page 2",
        assignees: [],
        labels: [{ name: "factory" }],
        author_association: "OWNER",
      },
    ];
    const fake = makeFakeGh({
      listPages: { 1: page1, 2: page2 },
    });
    const warnings: string[] = [];
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"] },
      maxItems: 1,
      onWarn: (message) => warnings.push(message),
    });

    const items = await source.listEligible();

    expect(items).toEqual([{ id: "GH-500", title: "Trusted on page 2" }]);
    expect(fake.calls).toEqual([
      ["api", "repos/o/r/issues?state=open&per_page=100&page=1&labels=factory"],
      ["api", "repos/o/r/issues?state=open&per_page=100&page=2&labels=factory"],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("100");
  });

  it("fails closed for untrusted, missing, or empty author_association and logs skipped count", async () => {
    const fake = makeFakeGh({
      listPayload: [
        {
          number: 101,
          title: "Owner issue",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
        },
        {
          number: 102,
          title: "Collaborator issue",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "COLLABORATOR",
        },
        {
          number: 103,
          title: "Outside author",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "NONE",
        },
        {
          number: 104,
          title: "First timer",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "FIRST_TIME_CONTRIBUTOR",
        },
        {
          number: 105,
          title: "Missing association",
          assignees: [],
          labels: [{ name: "factory" }],
        },
        {
          number: 106,
          title: "Empty association",
          assignees: [],
          labels: [{ name: "factory" }],
          author_association: "",
        },
      ],
    });
    const warnings: string[] = [];
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
      onWarn: (message) => warnings.push(message),
    });

    const items = await source.listEligible();

    expect(items).toEqual([
      { id: "GH-101", title: "Owner issue" },
      { id: "GH-102", title: "Collaborator issue" },
    ]);
    expect(fake.calls).toEqual([
      [
        "api",
        "repos/{owner}/{repo}/issues?state=open&per_page=100&page=1&labels=factory&assignee=none",
      ],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("4");
  });

  it("resolves viewer login for assignee=me when listing via gh api", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      listPayload: [
        {
          number: 7,
          title: "Assigned to bot",
          assignees: [{ login: "factory-bot" }],
          labels: [{ name: "factory" }],
          author_association: "MEMBER",
        },
      ],
    });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "me" },
      onWarn: () => {},
    });

    const items = await source.listEligible();

    expect(items).toEqual([{ id: "GH-7", title: "Assigned to bot" }]);
    expect(fake.calls).toEqual([
      ["api", "user", "--jq", ".login"],
      [
        "api",
        "repos/o/r/issues?state=open&per_page=100&page=1&labels=factory&assignee=factory-bot",
      ],
    ]);
  });

  it("uses {owner}/{repo} when no repo is configured and throws on gh failure", async () => {
    const fake = makeFakeGh({
      failOn: () => "auth required",
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: [] },
    });

    await expect(source.listEligible()).rejects.toThrow(/auth required/);
    expect(fake.calls[0]).toEqual([
      "api",
      "repos/{owner}/{repo}/issues?state=open&per_page=100&page=1",
    ]);
  });

  it("excludes issues carrying inProgressLabel before applying maxItems in assignee 'me' and label-only modes", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      listPayload: [
        {
          number: 1,
          title: "Already claimed",
          assignees: [{ login: "factory-bot" }],
          labels: [{ name: "factory" }, { name: "In-Progress" }],
          author_association: "OWNER",
        },
        {
          number: 2,
          title: "Unstarted",
          assignees: [{ login: "factory-bot" }],
          labels: [{ name: "factory" }],
          author_association: "OWNER",
        },
      ],
    });

    const meSource = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "me" },
      inProgressLabel: "in-progress",
      maxItems: 1,
    });
    expect((await meSource.listEligible()).map((i) => i.id)).toEqual(["GH-2"]);

    const labelOnlySource = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"] },
      inProgressLabel: "in-progress",
      maxItems: 1,
    });
    expect((await labelOnlySource.listEligible()).map((i) => i.id)).toEqual(["GH-2"]);
  });

  it("paginates past a page full of inProgressLabel issues to find unstarted items", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      number: i + 1,
      title: `In progress ${i + 1}`,
      assignees: [{ login: "factory-bot" }],
      labels: [{ name: "factory" }, { name: "in-progress" }],
      author_association: "OWNER",
    }));
    const page2 = [
      {
        number: 101,
        title: "Unstarted on page 2",
        assignees: [{ login: "factory-bot" }],
        labels: [{ name: "factory" }],
        author_association: "OWNER",
      },
    ];
    const fake = makeFakeGh({
      viewer: "factory-bot",
      listPages: { 1: page1, 2: page2 },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"] },
      inProgressLabel: "in-progress",
      maxItems: 1,
    });

    const items = await source.listEligible();
    expect(items).toEqual([{ id: "GH-101", title: "Unstarted on page 2" }]);
  });
});

describe("GitHubIssuesSource.claim", () => {
  const item: WorkItem = { id: "GH-42", title: "Fix bug" };

  it("resolves viewer once without --repo, assigns viewer, and returns true", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: { 42: { author: { login: "alice" }, assignees: [], labels: [] } },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    expect(await source.claim(item)).toBe(true);
    expect(fake.calls[0]).toEqual(["api", "user", "--jq", ".login"]);
    expect(fake.calls[1]).toEqual([
      "issue",
      "view",
      "42",
      "--json",
      "author,assignees,labels",
      "--repo",
      "o/r",
    ]);
    expect(fake.calls[2]).toEqual([
      "issue",
      "edit",
      "42",
      "--add-assignee",
      "factory-bot",
      "--repo",
      "o/r",
    ]);

    // Second call reuses cached viewer without calling `gh api user` again.
    await source.reset(item);
    expect(fake.calls.filter((c) => c[0] === "api")).toHaveLength(1);
  });

  it("returns false when unassigned mode sees an already-assigned issue", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: { author: { login: "alice" }, assignees: [{ login: "other-bot" }], labels: [] },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    expect(await source.claim(item)).toBe(false);
    expect(fake.calls.some((c) => c[1] === "edit")).toBe(false);
  });

  it("returns false when already assigned to viewer outside 'me' mode", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: { author: { login: "alice" }, assignees: [{ login: "factory-bot" }], labels: [] },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"] },
    });

    expect(await source.claim(item)).toBe(false);
    expect(fake.calls.some((c) => c[1] === "edit")).toBe(false);
  });

  it("supports inProgressLabel for claim and idempotency in 'me' mode", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: {
          author: { login: "alice" },
          assignees: [{ login: "factory-bot" }],
          labels: [],
        },
        43: {
          author: { login: "alice" },
          assignees: [{ login: "factory-bot" }],
          labels: [{ name: "in-progress" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "me" },
      inProgressLabel: "in-progress",
    });

    expect(await source.claim({ id: "GH-42", title: "Ready" })).toBe(true);
    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--add-assignee",
      "factory-bot",
      "--add-label",
      "in-progress",
    ]);

    expect(await source.claim({ id: "GH-43", title: "Already claimed" })).toBe(false);
  });
});

describe("GitHubIssuesSource.comment and listComments", () => {
  const item: WorkItem = { id: "GH-42", title: "Fix bug" };

  it("posts comments with the hidden ghostrail marker", async () => {
    const fake = makeFakeGh();
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: [] },
    });

    await source.comment(item, "Blocked on schema question.");

    expect(fake.calls).toEqual([
      [
        "issue",
        "comment",
        "42",
        "--body",
        `Blocked on schema question.\n\n${GHOSTRAIL_MARKER}`,
        "--repo",
        "o/r",
      ],
    ]);
  });

  it("lists comments oldest-first without a prior listEligible call", async () => {
    const fake = makeFakeGh({
      commentsByNumber: {
        42: [
          {
            author: { login: "alice" },
            body: "Use strict mode",
            createdAt: "2026-07-01T10:00:00Z",
          },
          { author: { login: "bob" }, body: "Agreed", createdAt: "2026-07-01T11:00:00Z" },
        ],
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: [] },
    });

    const comments = await source.listComments(item);

    expect(comments).toEqual([
      { author: "alice", body: "Use strict mode", createdAt: "2026-07-01T10:00:00Z" },
      { author: "bob", body: "Agreed", createdAt: "2026-07-01T11:00:00Z" },
    ]);
  });
});

describe("GitHubIssuesSource.reassignToHuman", () => {
  const item: WorkItem = { id: "GH-42", title: "Fix bug" };

  it("hands back to prior human assignee recorded before claim", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: { author: { login: "carol" }, assignees: [{ login: "bob" }], labels: [] },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"] },
    });

    expect(await source.claim(item)).toBe(true);
    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "factory-bot",
      "--add-assignee",
      "bob",
    ]);
  });

  it("falls back to issue author when there was no prior human assignee", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: { author: { login: "alice" }, assignees: [], labels: [] },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "factory-bot",
      "--add-assignee",
      "alice",
    ]);
  });

  it("prefers explicit humanAssignee over prior assignee or author", async () => {
    const fake = makeFakeGh({ viewer: "factory-bot" });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"] },
      humanAssignee: "lead-dev",
      inProgressLabel: "in-progress",
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "factory-bot",
      "--add-assignee",
      "lead-dev",
      "--remove-label",
      "in-progress",
    ]);
  });

  it("only removes bot assignee when the bot itself authored the issue", async () => {
    const fake = makeFakeGh({
      viewer: "factory-bot",
      ownershipByNumber: {
        42: { author: { login: "factory-bot" }, assignees: [{ login: "factory-bot" }], labels: [] },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"] },
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual(["issue", "edit", "42", "--remove-assignee", "factory-bot"]);
  });

  it("keeps viewer assigned and preserves queue labels under assignee 'unassigned' when humanAssignee matches viewer", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [{ login: "maintainer" }],
          labels: [{ name: "Factory" }, { name: "in-progress" }, { name: "bug" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      humanAssignee: "Maintainer",
      inProgressLabel: "in-progress",
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual(["issue", "edit", "42", "--remove-label", "in-progress"]);
  });

  it("assigns viewer when missing and preserves queue labels under assignee 'unassigned' when single-account viewer authored the issue", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [],
          labels: [{ name: "factory" }, { name: "enhancement" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual(["issue", "edit", "42", "--add-assignee", "maintainer"]);
  });

  it("strips eligible queue labels and inProgressLabel on a label-only queue in single-account mode", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [{ login: "maintainer" }],
          labels: [{ name: "Factory" }, { name: "in-progress" }, { name: "bug" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"] },
      humanAssignee: "Maintainer",
      inProgressLabel: "in-progress",
    });

    await source.reassignToHuman(item);

    const editCall = fake.calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCall).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "maintainer",
      "--remove-label",
      "in-progress",
      "--remove-label",
      "Factory",
    ]);
    const commentCall = fake.calls.find((c) => c[0] === "issue" && c[1] === "comment");
    expect(commentCall?.[4]).toContain("<!-- ghostrail:handback -->");
    expect(commentCall?.[4]).toContain(GHOSTRAIL_MARKER);
  });

  it("keeps eligible labels intact in assignee 'me' mode since removing viewer leaves the queue", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [{ login: "maintainer" }],
          labels: [{ name: "factory" }, { name: "in-progress" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"], assignee: "me" },
      humanAssignee: "maintainer",
      inProgressLabel: "in-progress",
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "maintainer",
      "--remove-label",
      "in-progress",
    ]);
  });

  it("keeps viewer assigned and removes inProgressLabel on an epic sub-issue without queue labels under assignee 'unassigned'", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [{ login: "maintainer" }],
          labels: [{ name: "in-progress" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      humanAssignee: "maintainer",
      inProgressLabel: "in-progress",
    });

    await source.reassignToHuman(item);

    expect(fake.calls.at(-1)).toEqual(["issue", "edit", "42", "--remove-label", "in-progress"]);
  });

  it("skips gh issue edit when a single-account issue under assignee 'unassigned' is already assigned and no inProgressLabel is set", async () => {
    const fake = makeFakeGh({
      viewer: "maintainer",
      ownershipByNumber: {
        42: {
          author: { login: "maintainer" },
          assignees: [{ login: "maintainer" }],
          labels: [{ name: "factory" }],
        },
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      humanAssignee: "maintainer",
    });

    await source.reassignToHuman(item);

    expect(fake.calls.filter((c) => c[0] === "issue" && c[1] === "edit")).toHaveLength(0);
  });
});

describe("GitHubIssuesSource.reset", () => {
  const item: WorkItem = { id: "GH-42", title: "Fix bug" };

  it("removes bot assignee and optional inProgressLabel", async () => {
    const fake = makeFakeGh({ viewer: "factory-bot" });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
      inProgressLabel: "in-progress",
    });

    await source.reset(item);

    expect(fake.calls.at(-1)).toEqual([
      "issue",
      "edit",
      "42",
      "--remove-assignee",
      "factory-bot",
      "--remove-label",
      "in-progress",
      "--repo",
      "o/r",
    ]);
  });

  it("keeps bot assignee in 'me' mode and only removes inProgressLabel when configured", async () => {
    const fake = makeFakeGh({ viewer: "factory-bot" });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "me" },
      inProgressLabel: "in-progress",
    });

    await source.reset(item);

    expect(fake.calls.at(-1)).toEqual(["issue", "edit", "42", "--remove-label", "in-progress"]);
  });
});

describe("GitHubIssuesSource.getTrustedAuthors", () => {
  it("returns the authenticated viewer login so viewer-authored recurrence markers stay trusted even when GHOSTRAIL_SELF_LOGINS only lists other bots", async () => {
    const recurrence = parseRecurrence("#weekly");
    if (recurrence === undefined) throw new Error("expected #weekly recurrence");
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const markerBody = recurrenceComment(recurrence, future);
    const fake = makeFakeGh({
      viewer: "Factory-Bot",
      commentsByNumber: {
        42: [
          {
            author: { login: "Factory-Bot" },
            body: markerBody,
            createdAt: new Date().toISOString(),
            authorAssociation: "MEMBER",
          },
        ],
      },
    });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    const sourceTrusted = await source.getTrustedAuthors();
    expect(sourceTrusted).toEqual(["Factory-Bot"]);

    // Merge with an unrelated GHOSTRAIL_SELF_LOGINS entry (e.g. coderabbitai).
    const trustedAuthors = new Set(
      ["coderabbitai", ...sourceTrusted].map((author) => author.toLowerCase()),
    );
    const comments = await source.listComments({ id: "GH-42", title: "Weekly audit #weekly" });
    const scheduledAt = lastScheduledAt(comments, trustedAuthors);
    expect(scheduledAt).toBeDefined();
    expect(isDue(scheduledAt, new Date())).toBe(false);
  });
});

describe("github-issues config parsing", () => {
  it("parses [source] with kind = github-issues and optional repo", () => {
    const toml = `
[factory]
name = "gh-factory"
base_branch = "main"

[source]
kind = "github-issues"
repo = "octocat/hello-world"
eligible = { label = ["factory", "bug"], assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/resolve-issue.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source).toEqual({
      kind: "github-issues",
      team: "",
      repo: "octocat/hello-world",
      eligible: { labels: ["factory", "bug"], assignee: "unassigned" },
    });
  });

  it("rejects empty string for source.repo", () => {
    const toml = `
[factory]
name = "gh-factory"

[source]
kind = "github-issues"
repo = ""

[agent]
kind = "claude-code"
prompt = "prompts/resolve-issue.md"
`;
    const result = parseConfig(toml);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.repo")).toBe(true);
  });
});

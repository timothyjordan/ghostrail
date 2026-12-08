import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";
import type { WorkItem } from "../../src/loop/ports.js";
import type { GhRunner } from "../../src/publish/gh.js";
import { GHOSTRAIL_MARKER } from "../../src/publish/githost.js";
import {
  GitHubIssuesSource,
  formatIssueId,
  ghIssueListArgs,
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
    Array<{ author?: { login?: string } | null; body: string; createdAt: string }>
  >;
  authorAssociationByNumber?: Record<number, string>;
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
      const issueMatch = /^repos\/.+\/issues\/(\d+)$/.exec(argv[1]);
      if (issueMatch?.[1] !== undefined) {
        const issueNumber = Number(issueMatch[1]);
        const association = opts.authorAssociationByNumber?.[issueNumber] ?? "OWNER";
        return { exitCode: 0, stdout: `${association}\n`, stderr: "" };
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
});

describe("GitHubIssuesSource.listEligible", () => {
  it("lists eligible issues mapped to WorkItem[] and scopes with --repo", async () => {
    const fake = makeFakeGh({
      listPayload: [
        {
          number: 42,
          title: "Add dark mode",
          url: "https://github.com/o/r/issues/42",
          body: "Please add dark mode.",
          assignees: [],
          labels: [{ name: "factory" }],
        },
        {
          number: 43,
          title: "No body issue",
          url: "https://github.com/o/r/issues/43",
          body: "   ",
          assignees: [],
          labels: [{ name: "factory" }],
        },
      ],
    });
    const source = new GitHubIssuesSource(fake.runner, {
      repo: "o/r",
      eligible: { labels: ["factory"], assignee: "unassigned" },
      maxItems: 5,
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
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[0]).toContain("--repo");
    expect(fake.calls[0]).toContain("o/r");
    expect(fake.calls[0]).toContain("--label");
    expect(fake.calls[0]).toContain("factory");
    expect(fake.calls[0]).toContain("no:assignee");
    expect(fake.calls[1]).toEqual(["api", "repos/o/r/issues/42", "--jq", ".author_association"]);
    expect(fake.calls[2]).toEqual(["api", "repos/o/r/issues/43", "--jq", ".author_association"]);
  });

  it("defensively filters out assigned issues when assignee is unassigned", async () => {
    const fake = makeFakeGh({
      listPayload: [
        { number: 1, title: "Open", assignees: [] },
        { number: 2, title: "Already taken", assignees: [{ login: "someone" }] },
      ],
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    const items = await source.listEligible();
    expect(items).toEqual([{ id: "GH-1", title: "Open" }]);
  });

  it("verifies author_association via gh api and fails closed for untrusted or failed lookups", async () => {
    const fake = makeFakeGh({
      listPayload: [
        { number: 101, title: "Owner issue", assignees: [], labels: [{ name: "factory" }] },
        { number: 102, title: "Collaborator issue", assignees: [], labels: [{ name: "factory" }] },
        { number: 103, title: "Outside author", assignees: [], labels: [{ name: "factory" }] },
        { number: 104, title: "First timer", assignees: [], labels: [{ name: "factory" }] },
        { number: 105, title: "Lookup failure", assignees: [], labels: [{ name: "factory" }] },
        { number: 106, title: "Empty lookup", assignees: [], labels: [{ name: "factory" }] },
      ],
      authorAssociationByNumber: {
        101: "OWNER",
        102: "COLLABORATOR",
        103: "NONE",
        104: "FIRST_TIME_CONTRIBUTOR",
        106: "",
      },
      failOn: (args) =>
        args[0] === "api" && args[1]?.endsWith("/issues/105") ? "HTTP 403 rate limit" : undefined,
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: ["factory"], assignee: "unassigned" },
    });

    const items = await source.listEligible();

    expect(items).toEqual([
      { id: "GH-101", title: "Owner issue" },
      { id: "GH-102", title: "Collaborator issue" },
    ]);
    expect(fake.calls[0]).toEqual(
      ghIssueListArgs({ labels: ["factory"], assignee: "unassigned" }, 50),
    );
    expect(fake.calls[1]).toEqual([
      "api",
      "repos/{owner}/{repo}/issues/101",
      "--jq",
      ".author_association",
    ]);
    expect(fake.calls[3]).toEqual([
      "api",
      "repos/{owner}/{repo}/issues/103",
      "--jq",
      ".author_association",
    ]);
    expect(fake.calls[5]).toEqual([
      "api",
      "repos/{owner}/{repo}/issues/105",
      "--jq",
      ".author_association",
    ]);
  });

  it("omits --repo when no repo is configured and throws on gh failure", async () => {
    const fake = makeFakeGh({
      failOn: () => "auth required",
    });
    const source = new GitHubIssuesSource(fake.runner, {
      eligible: { labels: [] },
    });

    await expect(source.listEligible()).rejects.toThrow(/auth required/);
    expect(fake.calls[0]).not.toContain("--repo");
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

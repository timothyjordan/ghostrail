import { describe, expect, it } from "vitest";
import { GhHost, parseCommentList, parseInlineCommentList } from "../../src/publish/gh.js";

describe("parseInlineCommentList", () => {
  it("parses single-page inline review comments with line, original_line, and diff_hunk", () => {
    const stdout = JSON.stringify([
      {
        id: 101,
        in_reply_to_id: null,
        user: { login: "alice" },
        author_association: "OWNER",
        path: "src/app.ts",
        line: 42,
        original_line: 40,
        diff_hunk: "@@ -38,5 +38,7 @@\n+const x = 1;",
        body: "Rename x to count",
        created_at: "2026-03-01T10:00:00Z",
      },
      {
        id: 102,
        in_reply_to_id: 101,
        user: { login: "bob" },
        author_association: "COLLABORATOR",
        path: "src/app.ts",
        line: null,
        original_line: 40,
        diff_hunk: "@@ -38,5 +38,7 @@\n+const x = 1;",
        body: "Agree with rename",
        created_at: "2026-03-01T10:05:00Z",
      },
    ]);

    expect(parseInlineCommentList(stdout)).toEqual([
      {
        id: "101",
        kind: "inline",
        author: "alice",
        authorAssociation: "OWNER",
        path: "src/app.ts",
        line: 42,
        originalLine: 40,
        diffHunk: "@@ -38,5 +38,7 @@\n+const x = 1;",
        body: "Rename x to count",
        createdAt: "2026-03-01T10:00:00Z",
      },
      {
        id: "102",
        kind: "inline",
        inReplyToId: "101",
        author: "bob",
        authorAssociation: "COLLABORATOR",
        path: "src/app.ts",
        originalLine: 40,
        diffHunk: "@@ -38,5 +38,7 @@\n+const x = 1;",
        body: "Agree with rename",
        createdAt: "2026-03-01T10:05:00Z",
      },
    ]);
  });

  it("parses concatenated JSON arrays emitted by gh api --paginate", () => {
    const page1 = JSON.stringify([
      {
        id: 1,
        user: { login: "alice" },
        path: "a.md",
        line: 5,
        body: "first page",
        created_at: "2026-03-01T00:00:00Z",
      },
    ]);
    const page2 = JSON.stringify([
      {
        id: 2,
        user: { login: "bob" },
        path: "b.md",
        line: 9,
        body: "second page with [brackets]",
        created_at: "2026-03-01T01:00:00Z",
      },
    ]);

    const parsed = parseInlineCommentList(`${page1}\n${page2}`);
    expect(parsed.map((c) => c.id)).toEqual(["1", "2"]);
    expect(parsed[1]?.body).toBe("second page with [brackets]");
  });

  it("parses slurped arrays of arrays", () => {
    const stdout = JSON.stringify([
      [
        {
          id: 11,
          user: { login: "alice" },
          body: "p1",
          created_at: "2026-03-01T00:00:00Z",
        },
      ],
      [
        {
          id: 12,
          user: { login: "bob" },
          body: "p2",
          created_at: "2026-03-01T01:00:00Z",
        },
      ],
    ]);

    expect(parseInlineCommentList(stdout).map((c) => c.id)).toEqual(["11", "12"]);
  });

  it("extracts numeric REST comment id from conversation comment url", () => {
    const stdout = JSON.stringify({
      comments: [
        {
          id: "IC_kwDO1234",
          url: "https://github.com/owner/repo/pull/7#issuecomment-555123",
          author: { login: "alice" },
          authorAssociation: "OWNER",
          body: "Looks good",
          createdAt: "2026-03-01T00:00:00Z",
        },
      ],
    });
    expect(parseCommentList(stdout)).toEqual([
      {
        id: "555123",
        author: "alice",
        authorAssociation: "OWNER",
        body: "Looks good",
        createdAt: "2026-03-01T00:00:00Z",
      },
    ]);
  });
});

describe("GhHost inline review comments, replies, and reactions", () => {
  it("fetches inline review comments with --paginate and scopes to repoSlug when provided", async () => {
    const calls: string[][] = [];
    const host = new GhHost(async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stdout: "[]", stderr: "" };
    }, "acme/docs");

    await host.listReviewComments(42);
    expect(calls).toEqual([["api", "repos/acme/docs/pulls/42/comments", "--paginate"]]);
  });

  it("uses {owner}/{repo} placeholder when repoSlug is omitted", async () => {
    const calls: string[][] = [];
    const host = new GhHost(async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stdout: "[]", stderr: "" };
    });

    await host.listReviewComments(42);
    expect(calls).toEqual([["api", "repos/{owner}/{repo}/pulls/42/comments", "--paginate"]]);
  });

  it("replies in-thread via the inline reply endpoint", async () => {
    const calls: string[][] = [];
    const host = new GhHost(async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stdout: "{}", stderr: "" };
    }, "acme/docs");

    await host.replyToReviewComment(42, "9001", "Done!\n\n<!-- ghostrail -->");
    expect(calls).toEqual([
      [
        "api",
        "repos/acme/docs/pulls/42/comments/9001/replies",
        "-X",
        "POST",
        "-f",
        "body=Done!\n\n<!-- ghostrail -->",
      ],
    ]);
  });

  it("adds reactions to conversation (issues) and inline (pulls) comments", async () => {
    const calls: string[][] = [];
    const host = new GhHost(async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stdout: "{}", stderr: "" };
    }, "acme/docs");

    await host.addCommentReaction("111", "conversation", "rocket");
    await host.addCommentReaction("222", "inline", "rocket");
    expect(calls).toEqual([
      [
        "api",
        "repos/acme/docs/issues/comments/111/reactions",
        "-X",
        "POST",
        "-f",
        "content=rocket",
      ],
      ["api", "repos/acme/docs/pulls/comments/222/reactions", "-X", "POST", "-f", "content=rocket"],
    ]);
  });

  it("rejects non-numeric comment IDs before invoking gh api", async () => {
    const host = new GhHost(async () => ({ exitCode: 0, stdout: "{}", stderr: "" }), "acme/docs");
    await expect(host.replyToReviewComment(1, "../evil", "x")).rejects.toThrow(/invalid/i);
    await expect(host.addCommentReaction("abc", "inline", "rocket")).rejects.toThrow(/invalid/i);
  });

  it("uses parent review submitted_at as effective createdAt and skips PENDING draft reviews", async () => {
    const calls: string[][] = [];
    const commentsPayload = JSON.stringify([
      {
        id: 1001,
        pull_request_review_id: 500,
        user: { login: "alice" },
        author_association: "OWNER",
        path: "docs/report.md",
        line: 10,
        body: "Drafted at 10:00, submitted at 10:10",
        created_at: "2026-03-01T10:00:00Z",
      },
      {
        id: 1002,
        pull_request_review_id: 501,
        user: { login: "alice" },
        author_association: "OWNER",
        path: "docs/report.md",
        line: 20,
        body: "Still pending draft",
        created_at: "2026-03-01T10:02:00Z",
      },
      {
        id: 1003,
        pull_request_review_id: 502,
        user: { login: "bob" },
        author_association: "COLLABORATOR",
        path: "docs/report.md",
        line: 30,
        body: "Created after review submitted_at",
        created_at: "2026-03-01T10:15:00Z",
      },
    ]);
    const reviewsPayload = JSON.stringify([
      { id: 500, state: "CHANGES_REQUESTED", submitted_at: "2026-03-01T10:10:00Z" },
      { id: 501, state: "PENDING", submitted_at: null },
      { id: 502, state: "COMMENTED", submitted_at: "2026-03-01T10:12:00Z" },
    ]);

    const host = new GhHost(async (args) => {
      calls.push([...args]);
      if (args[1]?.endsWith("/comments")) {
        return { exitCode: 0, stdout: commentsPayload, stderr: "" };
      }
      if (args[1]?.endsWith("/reviews")) {
        return { exitCode: 0, stdout: reviewsPayload, stderr: "" };
      }
      return { exitCode: 0, stdout: "[]", stderr: "" };
    }, "acme/docs");

    const comments = await host.listReviewComments(42);
    expect(calls).toEqual([
      ["api", "repos/acme/docs/pulls/42/comments", "--paginate"],
      ["api", "repos/acme/docs/pulls/42/reviews", "--paginate"],
    ]);
    // Pending draft (1002) is excluded; 1001 uses submitted_at (10:10); 1003 keeps later created_at (10:15).
    expect(comments.map((c) => ({ id: c.id, createdAt: c.createdAt }))).toEqual([
      { id: "1001", createdAt: "2026-03-01T10:10:00Z" },
      { id: "1003", createdAt: "2026-03-01T10:15:00Z" },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { renderComments } from "../../src/loop/comments.js";
import type { Comment, WorkItem } from "../../src/loop/ports.js";
import { LinearSource, parseComments } from "../../src/source/linear.js";
import type { LinearRequester } from "../../src/source/linear.js";

/**
 * Oracle derived from the SPEC of the Linear comment reading path, not from the
 * implementation. A FAKE requester dispatches on the GraphQL operation-name
 * substring found in the query text and returns a canned payload, recording each
 * call so we can assert on the operation issued and the variables passed.
 */

interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
}

type CommentNode = {
  body: unknown;
  createdAt: unknown;
  user?: { displayName?: unknown } | null;
};

function makeFakeRequester(commentNodes: CommentNode[]): {
  requester: LinearRequester;
  calls: RecordedCall[];
  ops: () => string[];
  callFor: (op: string) => RecordedCall | undefined;
} {
  const calls: RecordedCall[] = [];

  const opNameOf = (query: string): string => {
    for (const name of ["IssueComments"]) {
      if (query.includes(name)) return name;
    }
    return "Unknown";
  };

  const requester: LinearRequester = async (query, variables) => {
    calls.push({ query, variables });
    const op = opNameOf(query);
    switch (op) {
      case "IssueComments":
        return { issue: { comments: { nodes: commentNodes } } };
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

describe("parseComments", () => {
  it("maps nodes to Comment[] preserving input order", () => {
    const data = {
      issue: {
        comments: {
          nodes: [
            { body: "first", createdAt: "2026-01-01T00:00:00.000Z", user: { displayName: "Ann" } },
            { body: "second", createdAt: "2026-01-02T00:00:00.000Z", user: { displayName: "Bob" } },
          ],
        },
      },
    };

    expect(parseComments(data)).toEqual([
      { author: "Ann", body: "first", createdAt: "2026-01-01T00:00:00.000Z" },
      { author: "Bob", body: "second", createdAt: "2026-01-02T00:00:00.000Z" },
    ]);
  });

  it("uses 'unknown' for author when user.displayName is not a string", () => {
    const data = {
      issue: {
        comments: {
          nodes: [{ body: "b", createdAt: "t", user: { displayName: 42 } }],
        },
      },
    };

    expect(parseComments(data)).toEqual([{ author: "unknown", body: "b", createdAt: "t" }]);
  });

  it("uses 'unknown' for author when user is null", () => {
    const data = {
      issue: { comments: { nodes: [{ body: "b", createdAt: "t", user: null }] } },
    };

    expect(parseComments(data)).toEqual([{ author: "unknown", body: "b", createdAt: "t" }]);
  });

  it("uses 'unknown' for author when user is absent", () => {
    const data = {
      issue: { comments: { nodes: [{ body: "b", createdAt: "t" }] } },
    };

    expect(parseComments(data)).toEqual([{ author: "unknown", body: "b", createdAt: "t" }]);
  });

  it("skips a node when body is not a string", () => {
    const data = {
      issue: {
        comments: {
          nodes: [
            { body: 123, createdAt: "t", user: { displayName: "Ann" } },
            { body: "ok", createdAt: "t2", user: { displayName: "Bob" } },
          ],
        },
      },
    };

    expect(parseComments(data)).toEqual([{ author: "Bob", body: "ok", createdAt: "t2" }]);
  });

  it("skips a node when createdAt is not a string", () => {
    const data = {
      issue: {
        comments: {
          nodes: [
            { body: "ok", createdAt: 999, user: { displayName: "Ann" } },
            { body: "keep", createdAt: "t2", user: { displayName: "Bob" } },
          ],
        },
      },
    };

    expect(parseComments(data)).toEqual([{ author: "Bob", body: "keep", createdAt: "t2" }]);
  });

  it("keeps displayName as author, stores immutable user.email in authorId, and does not leak email in renderComments", () => {
    const data = {
      issue: {
        comments: {
          nodes: [
            {
              body: "from bot",
              createdAt: "2026-01-01T00:00:00.000Z",
              user: { id: "user-123", email: "bot@example.com", displayName: "Ghostrail Bot" },
            },
          ],
        },
      },
    };

    const parsed = parseComments(data);
    expect(parsed).toEqual([
      {
        author: "Ghostrail Bot",
        authorId: "bot@example.com",
        body: "from bot",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    const rendered = renderComments(parsed);
    expect(rendered).toContain("> from @Ghostrail Bot at 2026-01-01T00:00:00.000Z");
    expect(rendered).not.toContain("bot@example.com");
  });

  it("falls back to immutable user.id in authorId when email is absent or empty while keeping displayName as author", () => {
    const data = {
      issue: {
        comments: {
          nodes: [
            {
              body: "no email",
              createdAt: "2026-01-01T00:00:00.000Z",
              user: { id: "user-123", displayName: "Display One" },
            },
            {
              body: "empty email",
              createdAt: "2026-01-02T00:00:00.000Z",
              user: { id: "user-456", email: "  ", displayName: "Display Two" },
            },
          ],
        },
      },
    };

    expect(parseComments(data)).toEqual([
      {
        author: "Display One",
        authorId: "user-123",
        body: "no email",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        author: "Display Two",
        authorId: "user-456",
        body: "empty email",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
  });

  it("returns [] when nodes is not an array", () => {
    expect(parseComments({ issue: { comments: { nodes: "nope" } } })).toEqual([]);
  });

  it("returns [] when nodes is missing", () => {
    expect(parseComments({ issue: { comments: {} } })).toEqual([]);
    expect(parseComments({ issue: {} })).toEqual([]);
    expect(parseComments({})).toEqual([]);
  });
});

describe("LinearSource.listComments", () => {
  it("issues IssueComments with variables.id = item identifier, without a prior listEligible, and returns mapped comments", async () => {
    const fake = makeFakeRequester([
      { body: "hi", createdAt: "2026-01-01T00:00:00.000Z", user: { displayName: "Ann" } },
      { body: "no user", createdAt: "2026-01-02T00:00:00.000Z", user: null },
    ]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: { labels: [] } });

    const item: WorkItem = { id: "TJ-77", title: "x" };
    const comments: Comment[] = await source.listComments(item);

    const call = fake.callFor("IssueComments");
    expect(call).toBeDefined();
    expect(call?.variables.id).toBe("TJ-77");
    expect(call?.query).toContain("user { id email displayName }");

    expect(comments).toEqual([
      { author: "Ann", body: "hi", createdAt: "2026-01-01T00:00:00.000Z" },
      { author: "unknown", body: "no user", createdAt: "2026-01-02T00:00:00.000Z" },
    ]);
  });

  it("does not require a Bootstrap or EligibleIssues call first", async () => {
    const fake = makeFakeRequester([]);
    const source = new LinearSource(fake.requester, { team: "TJ", eligible: { labels: [] } });

    await source.listComments({ id: "TJ-5", title: "y" });

    expect(fake.ops()).toEqual(["IssueComments"]);
  });
});

describe("LinearSource.getTrustedAuthors", () => {
  it("returns viewer email and id from Bootstrap and caches the lookup", async () => {
    let calls = 0;
    const requester: LinearRequester = async (query) => {
      calls++;
      expect(query).toContain("viewer { id email }");
      return {
        viewer: { id: "viewer-123", email: "bot@example.com" },
        teams: { nodes: [{ id: "team-1" }] },
        workflowStates: { nodes: [] },
      };
    };
    const source = new LinearSource(requester, { team: "TJ", eligible: { labels: [] } });

    expect(await source.getTrustedAuthors()).toEqual(["bot@example.com", "viewer-123"]);
    expect(await source.getTrustedAuthors()).toEqual(["bot@example.com", "viewer-123"]);
    expect(calls).toBe(1);
  });

  it("falls back to [viewer.id] when viewer email is absent", async () => {
    const requester: LinearRequester = async () => ({
      viewer: { id: "viewer-456" },
      teams: { nodes: [{ id: "team-1" }] },
      workflowStates: { nodes: [] },
    });
    const source = new LinearSource(requester, { team: "TJ", eligible: { labels: [] } });

    expect(await source.getTrustedAuthors()).toEqual(["viewer-456"]);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LINEAR_TIMEOUT_MS,
  type LinearRequester,
  LinearSource,
  createFetchRequester,
} from "../../src/source/linear.js";

describe("LinearSource on-demand UUID lookup (AUD-018)", () => {
  it("resolves issue UUID via IssueId query when acting without a prior listEligible and caches it", async () => {
    const calls: { op: string; variables: Record<string, unknown> }[] = [];
    const requester: LinearRequester = async (query, variables) => {
      const op = /\b(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "unknown";
      calls.push({ op, variables });
      if (op === "IssueId") {
        return { issue: { id: "uuid-999" } };
      }
      if (op === "CommentCreate") {
        return { commentCreate: { success: true } };
      }
      return {};
    };

    const source = new LinearSource(requester, {
      team: "TJ",
      eligible: { labels: [] },
    });
    const item = { id: "TJ-999", title: "Direct comment" };

    await source.comment(item, "first comment");
    await source.comment(item, "second comment");

    const idCalls = calls.filter((c) => c.op === "IssueId");
    expect(idCalls).toHaveLength(1);
    expect(idCalls[0]?.variables).toEqual({ id: "TJ-999" });

    const commentCalls = calls.filter((c) => c.op === "CommentCreate");
    expect(commentCalls).toHaveLength(2);
    expect((commentCalls[0]?.variables.input as { issueId?: string }).issueId).toBe("uuid-999");
    expect((commentCalls[1]?.variables.input as { issueId?: string }).issueId).toBe("uuid-999");
  });

  it("caches issue.id returned by listComments so a subsequent comment skips IssueId", async () => {
    const calls: string[] = [];
    const requester: LinearRequester = async (query) => {
      const op = /\b(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "unknown";
      calls.push(op);
      if (op === "IssueComments") {
        return {
          issue: {
            id: "uuid-from-comments",
            comments: { nodes: [] },
          },
        };
      }
      if (op === "CommentCreate") {
        return { commentCreate: { success: true } };
      }
      return {};
    };

    const source = new LinearSource(requester, {
      team: "TJ",
      eligible: { labels: [] },
    });
    const item = { id: "TJ-500", title: "Respond item" };

    await source.listComments(item);
    await source.comment(item, "follow up");

    expect(calls).toEqual(["IssueComments", "CommentCreate"]);
  });

  it("throws when IssueId returns no issue id", async () => {
    const requester: LinearRequester = async () => ({ issue: null });
    const source = new LinearSource(requester, {
      team: "TJ",
      eligible: { labels: [] },
    });
    await expect(source.comment({ id: "TJ-404", title: "Missing" }, "hi")).rejects.toThrow(
      /unknown issue TJ-404/,
    );
  });
});

describe("createFetchRequester timeout signal (AUD-020)", () => {
  it("attaches an AbortSignal to fetch calls by default", async () => {
    let capturedSignal: AbortSignal | null | undefined;
    const fakeFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    }) as unknown as typeof fetch;

    const request = createFetchRequester("lin_key", undefined, fakeFetch);
    const data = await request("query Test { viewer { id } }", {});

    expect(data).toEqual({ ok: true });
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(DEFAULT_LINEAR_TIMEOUT_MS).toBe(30_000);
  });
});

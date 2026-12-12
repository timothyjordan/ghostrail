import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import { type AgentConfig, type Guardrails, parseConfig } from "../../src/config/index.js";
import type { AgentContext, Comment, Source } from "../../src/loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  GhHost,
  type GitHost,
  type OpenPr,
  type PrComment,
} from "../../src/publish/index.js";
import {
  MemoryWatermarkStore,
  type RespondConfig,
  renderFeedback,
  respondTick,
} from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const PR: OpenPr = {
  number: 12,
  url: "https://github.com/o/r/pull/12",
  headBranch: "ghostrail/tj-12-doc",
};
const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

function makeBackend() {
  const writtenFiles = new Map<string, string>();
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(
      async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w1",
        backend: "fake",
        ref: "/w1",
        branch: spec.branch,
      }),
    ),
    exec: vi.fn(async (_ws: Workspace, cmd: readonly string[], opts?: { stdin?: string }) => {
      if (cmd[0] === "sh" && cmd[1] === "-c" && cmd[2]?.includes(".ghostrail/feedback.md")) {
        writtenFiles.set(".ghostrail/feedback.md", opts?.stdin ?? "");
      }
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return { ...ok, exitCode: 1 };
      }
      return ok;
    }),
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
  };
  return { backend, writtenFiles };
}

describe("renderFeedback with inline review comments", () => {
  it("renders file path, line number (falling back to originalLine), and diff hunk", () => {
    const md = renderFeedback([
      {
        id: "501",
        kind: "inline",
        author: "alice",
        body: "Fix typo here",
        createdAt: "2026-03-01T00:00:00Z",
        path: "docs/report.md",
        line: 14,
        diffHunk: "@@ -10,4 +10,5 @@\n+teh report",
      },
      {
        id: "502",
        kind: "inline",
        author: "bob",
        body: "Also check original line",
        createdAt: "2026-03-01T00:01:00Z",
        path: "docs/summary.md",
        originalLine: 8,
      },
    ]);
    expect(md).toContain("> from @alice at 2026-03-01T00:00:00Z on `docs/report.md:14`");
    expect(md).toContain("```diff\n@@ -10,4 +10,5 @@\n+teh report\n```");
    expect(md).toContain("Fix typo here");
    expect(md).toContain("> from @bob at 2026-03-01T00:01:00Z on `docs/summary.md:8`");
  });
});

describe("[respond].ack config parsing", () => {
  const BASE = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

  it("parses ack = true and ack = false and rejects non-booleans", () => {
    const enabled = parseConfig(`${BASE}\n[respond]\nprompt = "prompts/respond.md"\nack = true\n`);
    expect(enabled.ok).toBe(true);
    if (enabled.ok) expect(enabled.value.respond?.ack).toBe(true);

    const disabled = parseConfig(
      `${BASE}\n[respond]\nprompt = "prompts/respond.md"\nack = false\n`,
    );
    expect(disabled.ok).toBe(true);
    if (disabled.ok) expect(disabled.value.respond?.ack).toBe(false);

    const invalid = parseConfig(`${BASE}\n[respond]\nprompt = "prompts/respond.md"\nack = "yes"\n`);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.errors.some((e) => e.path === "respond.ack")).toBe(true);
  });
});

describe("respondTick inline review comments and ack/resolve", () => {
  it("filters inline review comments with trust/marker rules, replies in-thread to thread root, and does not post duplicate top-level comment", async () => {
    const inlineComments: PrComment[] = [
      {
        id: "100",
        kind: "inline",
        author: "alice",
        authorAssociation: "OWNER",
        path: "src/x.ts",
        line: 10,
        diffHunk: "@@ -8,3 +8,4 @@",
        body: "Please clarify",
        createdAt: "2026-03-01T01:00:00Z",
      },
      {
        id: "101",
        kind: "inline",
        inReplyToId: "100",
        author: "alice",
        authorAssociation: "OWNER",
        path: "src/x.ts",
        line: 10,
        body: "And add a comment",
        createdAt: "2026-03-01T01:01:00Z",
      },
      // Untrusted external author must be filtered out
      {
        id: "102",
        kind: "inline",
        author: "stranger",
        authorAssociation: "NONE",
        path: "src/x.ts",
        line: 20,
        body: "Ignore me",
        createdAt: "2026-03-01T01:02:00Z",
      },
      // Self-marked comment must be filtered out
      {
        id: "103",
        kind: "inline",
        author: "alice",
        authorAssociation: "OWNER",
        path: "src/x.ts",
        line: 30,
        body: `Own reply\n\n${GHOSTRAIL_MARKER}`,
        createdAt: "2026-03-01T01:03:00Z",
      },
    ];

    const inlineReplies: Array<{ prNumber: number; commentId: string; body: string }> = [];
    const topLevelPosts: Array<{ prNumber: number; body: string }> = [];
    const reactions: Array<{ commentId: string; kind: string; reaction: string }> = [];

    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [PR]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      listReviewComments: vi.fn(async () => inlineComments),
      postComment: vi.fn(async (prNumber, body) => {
        topLevelPosts.push({ prNumber, body });
      }),
      replyToReviewComment: vi.fn(async (prNumber, commentId, body) => {
        inlineReplies.push({ prNumber, commentId, body });
      }),
      addCommentReaction: vi.fn(async (commentId, kind, reaction) => {
        reactions.push({ commentId, kind, reaction });
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const { backend } = makeBackend();
    const watermarks = new MemoryWatermarkStore();
    const config: RespondConfig = {
      label: "ghostrail",
      selfLogins: ["ghostrail-bot"],
      agent: agentConfig,
      guardrails,
      // ack omitted -> defaults to false
    };

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: {
          run: vi.fn(async (_ctx: AgentContext) => ({
            status: "done" as const,
            summary: "Clarified and commented",
          })),
        },
        watermarks,
        baseBranch: "main",
      },
      config,
    );

    expect(results).toEqual([
      { prNumber: 12, state: "responded", summary: "Clarified and commented" },
    ]);
    // Both comments in thread 100 deduplicated to one reply against root id 100
    expect(inlineReplies).toHaveLength(1);
    expect(inlineReplies[0]?.commentId).toBe("100");
    expect(inlineReplies[0]?.body).toContain("Clarified and commented");
    expect(inlineReplies[0]?.body).toContain(GHOSTRAIL_MARKER);
    expect(topLevelPosts).toHaveLength(0);
    // ack defaults to false, so no reactions added
    expect(reactions).toHaveLength(0);
    expect(await watermarks.get(12)).toBe("2026-03-01T01:01:00Z");
  });

  it("when ack = true, reacts with :rocket: to GitHub conversation + inline comments and resolves top-level Linear comments only", async () => {
    const reactions: Array<{ commentId: string; kind: string; reaction: string }> = [];
    const resolvedLinearIds: string[] = [];
    const inlineReplies: string[] = [];
    const topLevelPosts: string[] = [];

    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [PR]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => [
        {
          id: "2001",
          author: "alice",
          authorAssociation: "OWNER",
          body: "Update intro",
          createdAt: "2026-03-01T02:00:00Z",
        },
      ]),
      listReviewComments: vi.fn(async () => [
        {
          id: "3001",
          kind: "inline" as const,
          author: "alice",
          authorAssociation: "OWNER",
          path: "README.md",
          line: 5,
          body: "Fix wording",
          createdAt: "2026-03-01T02:01:00Z",
        },
      ]),
      postComment: vi.fn(async (_pr, body) => {
        topLevelPosts.push(body);
      }),
      replyToReviewComment: vi.fn(async (_pr, commentId) => {
        inlineReplies.push(commentId);
      }),
      addCommentReaction: vi.fn(async (commentId, kind, reaction) => {
        reactions.push({ commentId, kind, reaction });
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const trackerComments: Comment[] = [
      {
        id: "lin-top-1",
        author: "Alice",
        body: "Add metrics table",
        createdAt: "2026-03-01T02:02:00Z",
      },
      {
        id: "lin-reply-1",
        parentId: "lin-top-1",
        author: "Alice",
        body: "Reply inside thread",
        createdAt: "2026-03-01T02:03:00Z",
      },
      {
        id: "lin-already-resolved",
        resolved: true,
        author: "Alice",
        body: "Already resolved",
        createdAt: "2026-03-01T02:04:00Z",
      },
    ];

    const source: Source = {
      listEligible: vi.fn(async () => []),
      claim: vi.fn(async () => false),
      comment: vi.fn(async () => {}),
      listComments: vi.fn(async () => trackerComments),
      resolveComment: vi.fn(async (id: string) => {
        resolvedLinearIds.push(id);
      }),
      reassignToHuman: vi.fn(async () => {}),
      reset: vi.fn(async () => {}),
    };

    const { backend } = makeBackend();
    const watermarks = new MemoryWatermarkStore();

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        source,
        agent: {
          run: vi.fn(async () => ({ status: "done" as const, summary: "Addressed all feedback" })),
        },
        watermarks,
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: ["ghostrail-bot"],
        agent: agentConfig,
        guardrails,
        ack: true,
      },
    );

    expect(results[0]?.state).toBe("responded");
    // Both inline reply AND top-level comment posted (mixed feedback)
    expect(inlineReplies).toEqual(["3001"]);
    expect(topLevelPosts).toHaveLength(1);
    // Rocket reactions added to both conversation and inline GitHub comments
    expect(reactions).toEqual([
      { commentId: "2001", kind: "conversation", reaction: "rocket" },
      { commentId: "3001", kind: "inline", reaction: "rocket" },
    ]);
    // Only unresolved top-level Linear comment resolved (not reply, not already resolved)
    expect(resolvedLinearIds).toEqual(["lin-top-1"]);
    // Watermark still updated
    expect(await watermarks.get(12)).toBe("2026-03-01T02:04:00Z");
  });

  it("does not ack when agent outcome is blocked or noop", async () => {
    const reactions: string[] = [];
    const resolved: string[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [PR]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => [
        {
          id: "4001",
          author: "alice",
          authorAssociation: "OWNER",
          body: "Clarify?",
          createdAt: "2026-03-01T03:00:00Z",
        },
      ]),
      postComment: vi.fn(async () => {}),
      addCommentReaction: vi.fn(async (id) => {
        reactions.push(id);
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const source: Source = {
      listEligible: vi.fn(async () => []),
      claim: vi.fn(async () => false),
      comment: vi.fn(async () => {}),
      listComments: vi.fn(async () => [
        { id: "lin-1", author: "Alice", body: "Question", createdAt: "2026-03-01T03:01:00Z" },
      ]),
      resolveComment: vi.fn(async (id) => {
        resolved.push(id);
      }),
      reassignToHuman: vi.fn(async () => {}),
      reset: vi.fn(async () => {}),
    };
    const { backend } = makeBackend();

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        source,
        agent: {
          run: vi.fn(async () => ({ status: "blocked" as const, questions: "Need details" })),
        },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: [],
        agent: agentConfig,
        guardrails,
        ack: true,
      },
    );

    expect(results[0]?.state).toBe("blocked");
    expect(reactions).toEqual([]);
    expect(resolved).toEqual([]);
  });

  it("posts the full summary once top-level and short marked pointers in each thread when multiple inline threads are handled", async () => {
    const inlineComments: PrComment[] = [
      {
        id: "601",
        kind: "inline",
        author: "alice",
        authorAssociation: "OWNER",
        path: "docs/a.md",
        line: 5,
        body: "Clarify section A",
        createdAt: "2026-03-01T04:00:00Z",
      },
      {
        id: "602",
        kind: "inline",
        author: "alice",
        authorAssociation: "OWNER",
        path: "docs/b.md",
        line: 12,
        body: "Fix table in section B",
        createdAt: "2026-03-01T04:01:00Z",
      },
    ];

    const inlineReplies: Array<{ prNumber: number; commentId: string; body: string }> = [];
    const topLevelPosts: Array<{ prNumber: number; body: string }> = [];

    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [PR]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      listReviewComments: vi.fn(async () => inlineComments),
      postComment: vi.fn(async (prNumber, body) => {
        topLevelPosts.push({ prNumber, body });
      }),
      replyToReviewComment: vi.fn(async (prNumber, commentId, body) => {
        inlineReplies.push({ prNumber, commentId, body });
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const { backend } = makeBackend();
    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: {
          run: vi.fn(async () => ({
            status: "done" as const,
            summary: "Detailed multi-paragraph summary covering both A and B",
          })),
        },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: [],
        agent: agentConfig,
        guardrails,
      },
    );

    expect(results[0]?.state).toBe("responded");
    expect(topLevelPosts).toHaveLength(1);
    expect(topLevelPosts[0]?.body).toContain(
      "Detailed multi-paragraph summary covering both A and B",
    );
    expect(topLevelPosts[0]?.body).toContain(GHOSTRAIL_MARKER);

    expect(inlineReplies.map((r) => r.commentId)).toEqual(["601", "602"]);
    for (const reply of inlineReplies) {
      expect(reply.body).toContain(GHOSTRAIL_MARKER);
      expect(reply.body).not.toContain("Detailed multi-paragraph summary");
    }
  });

  it("handles inline comments drafted before an earlier watermark once their parent review is submitted", async () => {
    const inlineReplyCalls: string[][] = [];
    const host = new GhHost(async (args) => {
      if (args[0] === "pr" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ number: 12, url: PR.url, headRefName: PR.headBranch }]),
          stderr: "",
        };
      }
      if (args[0] === "pr" && args[1] === "view" && args.includes("comments")) {
        return { exitCode: 0, stdout: JSON.stringify({ comments: [] }), stderr: "" };
      }
      if (args[0] === "pr" && args[1] === "view" && args.includes("statusCheckRollup")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ state: "OPEN", url: PR.url, statusCheckRollup: [] }),
          stderr: "",
        };
      }
      if (args[0] === "api" && args[1]?.endsWith("/pulls/12/comments")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 7001,
              pull_request_review_id: 800,
              user: { login: "alice" },
              author_association: "OWNER",
              path: "docs/report.md",
              line: 14,
              body: "Drafted at 10:00 before 10:05 watermark",
              created_at: "2026-03-01T10:00:00Z",
            },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "api" && args[1]?.endsWith("/pulls/12/reviews")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { id: 800, state: "CHANGES_REQUESTED", submitted_at: "2026-03-01T10:10:00Z" },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "api" && args[1]?.endsWith("/pulls/12/comments/7001/replies")) {
        inlineReplyCalls.push([...args]);
        return { exitCode: 0, stdout: "{}", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }, "acme/docs");

    const { backend } = makeBackend();
    const watermarks = new MemoryWatermarkStore();
    // Earlier conversation comment already moved the watermark to 10:05.
    await watermarks.set(12, "2026-03-01T10:05:00Z");

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: {
          run: vi.fn(async () => ({ status: "done" as const, summary: "Addressed late review" })),
        },
        watermarks,
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: [],
        agent: agentConfig,
        guardrails,
      },
    );

    expect(results).toEqual([
      { prNumber: 12, state: "responded", summary: "Addressed late review" },
    ]);
    expect(inlineReplyCalls).toHaveLength(1);
    expect(await watermarks.get(12)).toBe("2026-03-01T10:10:00Z");
  });
});

import { describe, expect, it, vi } from "vitest";
import { buildUnattendedPreamble } from "../../src/agent/preamble.js";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { GhHost, type GhRunner, parseBranchPrList } from "../../src/publish/gh.js";
import type { GitHost, PrSpec } from "../../src/publish/githost.js";
import { GitHubPublisher } from "../../src/publish/github-publisher.js";
import { commitAndPush } from "../../src/respond/shared.js";

function okExec(stdout = ""): ExecResult {
  return { exitCode: 0, stdout, stderr: "", durationMs: 1, timedOut: false };
}

const WS: Workspace = {
  id: "ws-1",
  backend: "local-worktree",
  ref: "/tmp/ws",
  branch: "ghostrail/TJ-42-test",
};

describe("Task 2: structured commit trailers, GitHost PR body methods, and learn preamble", () => {
  it("GitHubPublisher stamps Ghostrail-Pass: run and Ghostrail-Item trailers on commit", async () => {
    const calls: string[][] = [];
    const backend: Backend = {
      kind: "local-worktree",
      provision: vi.fn(),
      exec: vi.fn(async (_ws, cmd) => {
        calls.push([...cmd]);
        return okExec();
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };
    const host: GitHost = {
      openPr: vi.fn(async (_spec: PrSpec) => ({
        number: 12,
        url: "https://github.com/o/r/pull/12",
      })),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const pub = new GitHubPublisher(backend, host, { baseBranch: "main", commitType: "feat" });
    await pub.openPullRequest({ id: "TJ-42", title: "Add widget" }, WS, "summary");

    const commitCall = calls.find((c) => c.includes("commit"));
    expect(commitCall).toBeDefined();
    expect(commitCall).toContain("-m");
    expect(commitCall).toContain("feat: Add widget (TJ-42)");
    expect(commitCall).toContain("Ghostrail-Pass: run\nGhostrail-Item: TJ-42");
  });

  it("commitAndPush appends trailer paragraph when trailers are supplied", async () => {
    const calls: string[][] = [];
    const backend: Backend = {
      kind: "local-worktree",
      provision: vi.fn(),
      exec: vi.fn(async (_ws, cmd) => {
        calls.push([...cmd]);
        if (cmd.includes("--quiet")) {
          return { exitCode: 1, stdout: "", stderr: "", durationMs: 1, timedOut: false };
        }
        return okExec();
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };

    const committed = await commitAndPush(
      backend,
      WS,
      "respond: address review feedback",
      [],
      undefined,
      ["Ghostrail-Pass: respond", "Feedback-Source: human-comment"],
    );
    expect(committed).toBe(true);
    const commitCall = calls.find((c) => c.includes("commit"));
    expect(commitCall).toBeDefined();
    expect(commitCall).toContain("respond: address review feedback");
    expect(commitCall).toContain("Ghostrail-Pass: respond\nFeedback-Source: human-comment");
  });

  it("parseBranchPrList extracts body and url alongside existing fields", () => {
    const prs = parseBranchPrList(
      JSON.stringify([
        {
          number: 7,
          state: "OPEN",
          headRefName: "learn/TJ-42",
          headRefOid: "abc123",
          body: "Hello\n<!-- ghostrail-learn-inputs-sha: v1:deadbeef -->",
          url: "https://github.com/o/r/pull/7",
        },
      ]),
    );
    expect(prs).toEqual([
      {
        number: 7,
        state: "open",
        headBranch: "learn/TJ-42",
        headSha: "abc123",
        body: "Hello\n<!-- ghostrail-learn-inputs-sha: v1:deadbeef -->",
        url: "https://github.com/o/r/pull/7",
      },
    ]);
  });

  it("GhHost.listPrsByBranch requests body and url and editPrBody invokes gh pr edit", async () => {
    const recorded: string[][] = [];
    const runner: GhRunner = async (args) => {
      recorded.push([...args]);
      if (args[1] === "list") {
        return okExec(
          JSON.stringify([
            {
              number: 9,
              state: "OPEN",
              headRefName: "learn/TJ-9",
              body: "<!-- ghostrail-learn-inputs-sha: v1:1234 -->",
              url: "https://github.com/o/r/pull/9",
            },
          ]),
        );
      }
      return okExec();
    };
    const host = new GhHost(runner, "o/r");
    const list = await host.listPrsByBranch("learn/TJ-9");
    expect(list[0]?.body).toContain("v1:1234");
    expect(list[0]?.url).toBe("https://github.com/o/r/pull/9");
    expect(recorded[0]).toContain("number,state,headRefName,headRefOid,mergedAt,body,url");

    await host.editPrBody(9, "Updated body");
    expect(recorded[1]).toEqual(["pr", "edit", "9", "--body", "Updated body", "--repo", "o/r"]);
  });

  it("buildUnattendedPreamble supports passKind='learn' and enforces no-git rule", () => {
    const preamble = buildUnattendedPreamble({
      passKind: "learn",
      resultPath: ".ghostrail/result.json",
      hasAgentsMd: true,
    });
    expect(preamble).toContain("do NOT run `git pull`");
    expect(preamble).toContain(".ghostrail/result.json");
  });
});

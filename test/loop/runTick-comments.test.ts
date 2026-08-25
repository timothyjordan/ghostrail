import { describe, expect, it, vi } from "vitest";
import type { Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { COMMENTS_PATH } from "../../src/loop/comments.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import type { AgentOutcome, Comment, WorkItem } from "../../src/loop/ports.js";

// Wiring test for TJ-1583: an item's tracker comment thread (e.g. the bot's own
// past `blocked` question next to a human's reply) has to reach the agent
// before it runs, so a re-run after a human answers actually sees the answer.

const dummyExec = { exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false };

function makeConfig(): GhostrailConfig {
  const config = {
    factory: { name: "ghostrail", baseBranch: "main" },
    source: { kind: "github", team: "TJ", eligible: { state: "ready", labels: ["ghostrail"] } },
    agent: { kind: "claude-code", prompt: "./prompt.md", allowedTools: ["Edit", "Bash"] },
    backend: { kind: "fake" },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 1,
      budgetUsdPerItem: 5,
      timeoutMs: 1_800_000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 7_200_000,
      concurrency: 1,
    },
    output: { openPr: false, autoMerge: false },
  };
  return config as unknown as GhostrailConfig;
}

function makeDeps(comments: Comment[]) {
  const workspace: Workspace = { id: "ws-1", backend: "fake", ref: "ref-1", branch: "b/TJ-1" };
  const exec = vi.fn(async (_ws: Workspace, _args: string[]) => dummyExec);
  const run = vi.fn(async (): Promise<AgentOutcome> => ({ status: "done", summary: "did it" }));
  const listComments = vi.fn(async (_it: WorkItem) => comments);

  const deps = {
    repoPath: "/repo",
    source: {
      listEligible: vi.fn(async () => [{ id: "TJ-1", title: "Do the thing" } satisfies WorkItem]),
      claim: vi.fn(async () => true),
      comment: vi.fn(async () => {}),
      listComments,
      reassignToHuman: vi.fn(async () => {}),
      reset: vi.fn(async () => {}),
    },
    backend: {
      kind: "fake",
      provision: vi.fn(async () => workspace),
      exec,
      stream: vi.fn(async () => dummyExec),
      teardown: vi.fn(async () => {}),
    },
    agent: { run },
    gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
    publisher: { openPullRequest: vi.fn(async () => ({ number: 1, url: "https://x/1" })) },
    lock: { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) },
  } as unknown as LoopDeps;

  return { deps, exec, run, listComments };
}

describe("runTick — the comment thread reaches the workspace", () => {
  it("writes COMMENTS_PATH before running the agent when the item has comments", async () => {
    const comments: Comment[] = [
      {
        author: "ghostrail",
        body: "which backend should this use?",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        author: "alice",
        body: "use the local worktree backend",
        createdAt: "2026-01-02T00:00:00Z",
      },
    ];
    const { deps, exec, run, listComments } = makeDeps(comments);

    await runTick(deps, makeConfig());

    expect(listComments).toHaveBeenCalledTimes(1);
    expect(listComments.mock.calls[0]?.[0]?.id).toBe("TJ-1");

    const writeCallIndex = exec.mock.calls.findIndex(
      (call) => Array.isArray(call[1]) && call[1].join(" ").includes(COMMENTS_PATH),
    );
    expect(writeCallIndex).toBeGreaterThanOrEqual(0);

    const execCallOrder = exec.mock.invocationCallOrder[writeCallIndex];
    const runCallOrder = run.mock.invocationCallOrder[0];
    expect(execCallOrder).toBeLessThan(runCallOrder as number);
  });

  it("writes nothing when the item has no comments", async () => {
    const { deps, exec } = makeDeps([]);

    await runTick(deps, makeConfig());

    const writeCall = exec.mock.calls.find(
      (call) => Array.isArray(call[1]) && call[1].join(" ").includes(COMMENTS_PATH),
    );
    expect(writeCall).toBeUndefined();
  });

  it("still runs the agent when listComments rejects", async () => {
    const { deps, run, listComments } = makeDeps([]);
    listComments.mockRejectedValueOnce(new Error("tracker unreachable"));

    const out = await runTick(deps, makeConfig());

    expect(run).toHaveBeenCalledTimes(1);
    expect(out.results[0]?.state).toBe("done");
  });
});

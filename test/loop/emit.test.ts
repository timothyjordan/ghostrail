import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import type { RunEvent } from "../../src/store/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: ["pnpm test"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

const backend: Backend = {
  kind: "fake",
  provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
    id: "w",
    backend: "fake",
    ref: "/w",
    branch: spec.branch,
  }),
  exec: async () => ok,
  stream: async () => ok,
  teardown: async () => {},
};

describe("runTick event emission", () => {
  it("emits the run lifecycle to the event sink in order", async () => {
    const events: RunEvent[] = [];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1", title: "Bug" }],
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: { run: async () => ({ status: "done", summary: "fixed" }) },
      gate: {
        run: async () => ({
          passed: true,
          steps: [{ name: "pnpm test", exitCode: 0, durationMs: 3 }],
        }),
      },
      publisher: {
        openPullRequest: async () => ({ number: 9, url: "https://github.com/o/r/pull/9" }),
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: vi.fn(async (e: RunEvent) => void events.push(e)) },
    };

    const result = await runTick(deps, makeConfig());
    expect(result.results[0]?.state).toBe("done");

    expect(events.map((e) => e.type)).toEqual([
      "claimed",
      "provisioned",
      "agent_finished",
      "gate_step",
      "pr_opened",
      "outcome",
    ]);
    const pr = events.find((e) => e.type === "pr_opened");
    expect(pr).toMatchObject({ prNumber: 9 });
    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({ state: "done", summary: "fixed" });
  });

  it("carries the item's url onto the claimed event when it has one", async () => {
    const events: RunEvent[] = [];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [
          { id: "TJ-1", title: "Bug", url: "https://linear.app/acme/issue/TJ-1" },
        ],
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: { run: async () => ({ status: "done", summary: "fixed" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: {
        openPullRequest: async () => ({ number: 9, url: "https://github.com/o/r/pull/9" }),
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: vi.fn(async (e: RunEvent) => void events.push(e)) },
    };

    await runTick(deps, makeConfig());

    const claimed = events.find((e) => e.type === "claimed");
    expect(claimed).toMatchObject({ url: "https://linear.app/acme/issue/TJ-1" });
  });

  it("omits the claimed event's url when the item has none", async () => {
    const events: RunEvent[] = [];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1", title: "Bug" }],
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: { run: async () => ({ status: "done", summary: "fixed" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: {
        openPullRequest: async () => ({ number: 9, url: "https://github.com/o/r/pull/9" }),
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: vi.fn(async (e: RunEvent) => void events.push(e)) },
    };

    await runTick(deps, makeConfig());

    const claimed = events.find((e) => e.type === "claimed");
    expect(claimed?.type === "claimed" ? claimed.url : undefined).toBeUndefined();
  });

  it("carries a blocked run's questions onto the outcome event as summary", async () => {
    const events: RunEvent[] = [];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1", title: "Bug" }],
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: { run: async () => ({ status: "blocked", questions: "which database?" }) },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: {
        openPullRequest: async () => ({ number: 9, url: "https://github.com/o/r/pull/9" }),
      },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: vi.fn(async (e: RunEvent) => void events.push(e)) },
    };

    await runTick(deps, makeConfig());

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({ state: "blocked", summary: "which database?" });
  });
});

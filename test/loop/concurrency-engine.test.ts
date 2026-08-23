import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const backend: Backend = {
  kind: "fake",
  provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
    id: `w-${spec.branch}`,
    backend: "fake",
    ref: `/w/${spec.branch}`,
    branch: spec.branch,
  }),
  exec: async () => ok,
  stream: async () => ok,
  teardown: async () => {},
};

function makeConfig(concurrency: number, maxItemsPerRun: number): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency,
    },
    output: {
      openPr: false,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

describe("runTick in-repo parallelism", () => {
  it("runs up to `concurrency` items at once and preserves result order", async () => {
    const total = 6;
    const concurrency = 3;
    const items = Array.from({ length: total }, (_, i) => ({ id: `TJ-${i}`, title: `t${i}` }));

    let active = 0;
    let maxActive = 0;
    // A barrier that releases once `concurrency` agents are simultaneously active
    // (or after a safety timeout, so a serialized regression fails as an assertion,
    // not a hang).
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const safety = setTimeout(() => releaseBarrier(), 500);

    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => items,
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: {
        run: async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          if (active >= concurrency) releaseBarrier();
          await barrier;
          active--;
          // A measured zero, not silence. The tick charges an unreported cost
          // the per-item budget rather than nothing, so a fake agent that says
          // nothing would exhaust the run budget and skip the later items,
          // which would make this a budget test instead of a parallelism one.
          return { status: "noop", costUsd: 0 };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: {
        openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }),
      },
      lock: { acquire: async () => true, release: async () => {} },
    };

    const result = await runTick(deps, makeConfig(concurrency, total));
    clearTimeout(safety);

    expect(maxActive).toBe(concurrency);
    expect(result.results).toHaveLength(total);
    expect(result.results.map((r) => r.itemId)).toEqual(items.map((i) => i.id));
    expect(result.results.every((r) => r.state === "noop")).toBe(true);
  });

  it("serializes when concurrency is 1 (never two agents at once)", async () => {
    const items = Array.from({ length: 4 }, (_, i) => ({ id: `TJ-${i}`, title: `t${i}` }));
    let active = 0;
    let maxActive = 0;

    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => items,
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset: async () => {},
      },
      backend,
      agent: {
        run: async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          active--;
          // A measured zero, not silence. The tick charges an unreported cost
          // the per-item budget rather than nothing, so a fake agent that says
          // nothing would exhaust the run budget and skip the later items,
          // which would make this a budget test instead of a parallelism one.
          return { status: "noop", costUsd: 0 };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
    };

    const result = await runTick(deps, makeConfig(1, 4));
    expect(maxActive).toBe(1);
    expect(result.results.map((r) => r.itemId)).toEqual(items.map((i) => i.id));
  });
});

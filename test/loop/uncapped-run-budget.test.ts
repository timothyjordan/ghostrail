import { describe, expect, it, vi } from "vitest";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";

/**
 * Spec under test: specs/unlimited-guardrail-budget.spec.md (TJ-1581).
 *
 * `max_cost_usd_per_run = "unlimited"` must not starve a batch: with several
 * items and no measured cost reported by any of them, none may be skipped for
 * run-budget reasons, and the tick must log that it is running uncapped.
 *
 * Modeled after test/loop/runTick.adversarial.test.ts's fakes, trimmed to
 * what this scenario needs (no gate, no PR content beyond a URL).
 */

type WorkItem = { id: string; title: string };
type Workspace = { id: string; backend: string; ref: string; branch: string };

function item(id: string): WorkItem {
  return { id, title: `Item ${id}` };
}

function makeConfig(overrides: Partial<GhostrailConfig["guardrails"]> = {}): GhostrailConfig {
  const config = {
    factory: { name: "ghostrail", baseBranch: "main" },
    source: { kind: "github", team: "TJ", eligible: { state: "ready", labels: [] } },
    agent: { kind: "claude-code", prompt: "./prompt.md", allowedTools: ["Edit"] },
    backend: { kind: "fake" },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 5,
      budgetUsdPerItem: 3,
      timeoutMs: 1_800_000,
      maxCostUsdPerRun: "unlimited",
      claimTtlMs: 7_200_000,
      concurrency: 1,
      ...overrides,
    },
    output: { openPr: false, autoMerge: false },
  };
  return config as unknown as GhostrailConfig;
}

function makeDeps(eligible: WorkItem[]) {
  const acquire = vi.fn(async () => true);
  const release = vi.fn(async () => {});
  const listEligible = vi.fn(async () => eligible);
  const claim = vi.fn(async () => true);
  const comment = vi.fn(async () => {});
  const reassignToHuman = vi.fn(async () => {});
  const reset = vi.fn(async () => {});

  let n = 0;
  const provision = vi.fn(
    async (): Promise<Workspace> => ({
      id: `ws-${n}`,
      backend: "fake",
      ref: `/ws/${n}`,
      branch: `ghostrail/${n++}`,
    }),
  );
  const exec = vi.fn(async () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 0,
    timedOut: false,
  }));
  const teardown = vi.fn(async () => {});

  // Every run reports no cost at all, the worst case for a run budget.
  const run = vi.fn(async () => ({ status: "done" as const, summary: "did the work" }));

  const logger = { info: vi.fn(), warn: vi.fn() };

  const deps = {
    repoPath: "/repo",
    source: { listEligible, claim, comment, reassignToHuman, reset },
    backend: { kind: "fake", provision, exec, stream: exec, teardown },
    agent: { run },
    gate: { run: vi.fn(async () => ({ passed: true, steps: [] })) },
    publisher: {
      openPullRequest: vi.fn(async () => ({ number: 1, url: "https://example.test/pr/1" })),
    },
    lock: { acquire, release },
    logger,
  } as unknown as LoopDeps;

  return { deps, logger, claim };
}

describe('runTick: max_cost_usd_per_run = "unlimited" does not starve a batch', () => {
  it("claims and runs every eligible item, none skipped for budget", async () => {
    const items = [item("A"), item("B"), item("C"), item("D"), item("E")];
    const { deps, claim } = makeDeps(items);

    const out = await runTick(deps, makeConfig());

    expect(out.results).toHaveLength(items.length);
    expect(claim).toHaveBeenCalledTimes(items.length);
    for (const result of out.results) {
      expect(result.state).not.toBe("skipped");
    }
  });

  it("logs that the run budget is uncapped", async () => {
    const { deps, logger } = makeDeps([item("A")]);

    await runTick(deps, makeConfig());

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("max_cost_usd_per_run"));
  });

  it("does not log an uncapped warning when both guardrails are finite", async () => {
    const { deps, logger } = makeDeps([item("A")]);

    await runTick(deps, makeConfig({ maxCostUsdPerRun: 5, budgetUsdPerItem: 3 }));

    for (const call of logger.warn.mock.calls) {
      expect(String(call[0])).not.toContain("uncapped");
    }
  });

  it("logs uncapped for budget_usd_per_item too", async () => {
    const { deps, logger } = makeDeps([item("A")]);

    await runTick(deps, makeConfig({ maxCostUsdPerRun: 5, budgetUsdPerItem: "unlimited" }));

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("budget_usd_per_item"));
  });
});

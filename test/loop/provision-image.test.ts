import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "container", managedCheckout: false },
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

/**
 * Build a fake LoopDeps whose backend.provision records every ProvisionSpec it
 * receives into `captured`. Two eligible items so we can assert the contract
 * holds for every provision call, not just the first. A passing agent, gate,
 * and publisher drive each item to `state === "done"`.
 */
function makeDeps(captured: ProvisionSpec[], repoPath: string): LoopDeps {
  const backend: Backend = {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => {
      captured.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    },
    exec: async () => ok,
    stream: async () => ok,
    teardown: async () => {},
  };

  return {
    repoPath,
    source: {
      listEligible: async () => [
        { id: "TJ-1", title: "Bug" },
        { id: "TJ-2", title: "Feature" },
      ],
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
  };
}

describe("runTick container image", () => {
  it("passes config.backend.image into every provision spec when set", async () => {
    const captured: ProvisionSpec[] = [];
    const deps = makeDeps(captured, "/repo");
    const config = makeConfig();
    config.backend.image = "ghostrail-factory:local";

    const result = await runTick(deps, config);

    // The tick still completes each item.
    expect(result.results.every((r) => r.state === "done")).toBe(true);

    expect(captured.length).toBeGreaterThan(0);
    for (const spec of captured) {
      expect(spec.image).toBe("ghostrail-factory:local");
    }
  });

  it("leaves provision spec image undefined when config omits it", async () => {
    const captured: ProvisionSpec[] = [];
    const deps = makeDeps(captured, "/repo");
    const config = makeConfig();
    // config.backend.image is left undefined.

    const result = await runTick(deps, config);

    expect(result.results.every((r) => r.state === "done")).toBe(true);

    expect(captured.length).toBeGreaterThan(0);
    for (const spec of captured) {
      expect(spec.image).toBeUndefined();
    }
  });
});

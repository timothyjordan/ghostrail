import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import type {
  AgentOutcome,
  PullRequest,
  PullRequestContent,
  WorkItem,
} from "../../src/loop/ports.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeConfig(branchPrefix: string): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: { openPr: true, draft: false, autoMerge: false, branchPrefix, commitType: "chore" },
    artifacts: [],
  };
}

interface Captured {
  provisions: ProvisionSpec[];
  commitTypes: (string | undefined)[];
}

/**
 * Build a fake LoopDeps whose backend.provision records every ProvisionSpec and
 * whose publisher records the `commitType` (4th) argument of openPullRequest.
 * The agent is scripted with the given outcome. One eligible item, TJ-1.
 */
function makeDeps(captured: Captured, outcome: AgentOutcome): LoopDeps {
  const backend: Backend = {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => {
      captured.provisions.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    },
    exec: async () => ok,
    stream: async () => ok,
    teardown: async () => {},
  };

  return {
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
    agent: { run: async () => outcome },
    gate: {
      run: async () => ({ passed: true, steps: [] }),
    },
    publisher: {
      openPullRequest: async (
        _item: WorkItem,
        _workspace: Workspace,
        _summary: string,
        content?: PullRequestContent,
      ): Promise<PullRequest> => {
        captured.commitTypes.push(content?.commitType);
        return { number: 9, url: "https://github.com/o/r/pull/9" };
      },
    },
    lock: { acquire: async () => true, release: async () => {} },
  };
}

describe("runTick branch prefix and commit type threading", () => {
  it("prefixes the work branch with config.output.branchPrefix and the lowercased id", async () => {
    const captured: Captured = { provisions: [], commitTypes: [] };
    const deps = makeDeps(captured, { status: "done", summary: "fixed" });

    await runTick(deps, makeConfig("bot"));

    expect(captured.provisions.length).toBeGreaterThan(0);
    expect(captured.provisions[0]?.branch).toMatch(/^bot\/tj-1/);
  });

  it("threads the agent's conventional-commit type to openPullRequest as the 4th arg", async () => {
    const captured: Captured = { provisions: [], commitTypes: [] };
    const deps = makeDeps(captured, { status: "done", summary: "fixed", type: "feat" });

    await runTick(deps, makeConfig("bot"));

    expect(captured.commitTypes).toEqual(["feat"]);
  });

  it("passes undefined for the commitType arg when the agent declares no type", async () => {
    const captured: Captured = { provisions: [], commitTypes: [] };
    const deps = makeDeps(captured, { status: "done", summary: "fixed" });

    await runTick(deps, makeConfig("bot"));

    expect(captured.commitTypes).toEqual([undefined]);
  });
});

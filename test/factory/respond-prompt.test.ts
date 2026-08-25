import { describe, expect, it } from "vitest";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type BuildContext, buildRespondDeps } from "../../src/factory/build.js";
import type { Lock } from "../../src/loop/index.js";

const lock: Lock = { acquire: async () => true, release: async () => {} };

function makeConfig(overrides: Partial<GhostrailConfig> = {}): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: ["factory"] } },
    agent: {
      kind: "claude-code",
      prompt: "prompts/resolve-issue.md",
      allowedTools: ["Read", "Edit", "Bash"],
    },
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
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
    ...overrides,
  };
}

const ctx: BuildContext = {
  repoPath: "/repo",
  // Outside the checkout, as it is in production: state is keyed by the
  // repo, not by the directory a command happened to run in.
  stateDir: "/state/repos/example",
  linearApiKey: "linear-key-123456",
  lock,
};

describe("buildRespondDeps prompt selection", () => {
  it("uses the respond section's own prompt while keeping agent kind + allowedTools", () => {
    const config = makeConfig({ respond: { prompt: "prompts/respond.md", ignoreAuthors: [] } });
    const result = buildRespondDeps(config, ctx);

    expect(result.config.agent.prompt).toBe("prompts/respond.md");
    expect(result.config.agent.allowedTools).toEqual(config.agent.allowedTools);
    expect(result.config.agent.kind).toBe(config.agent.kind);
  });

  it("falls back to the work prompt when respond is undefined", () => {
    const config = makeConfig();
    expect(config.respond).toBeUndefined();

    const result = buildRespondDeps(config, ctx);

    expect(result.config.agent.prompt).toBe(config.agent.prompt);
  });

  it("threads [factory].base_branch into the deps, for the merge-and-resolve flow", () => {
    const config = makeConfig();
    const result = buildRespondDeps(config, ctx);
    expect(result.deps.baseBranch).toBe("main");
  });
});

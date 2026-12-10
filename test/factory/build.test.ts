import { describe, expect, it } from "vitest";
import { ContainerBackend } from "../../src/backend/container.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import {
  type BuildContext,
  buildBackend,
  buildLoopDeps,
  buildReleaseDeps,
  buildRespondDeps,
  buildSource,
} from "../../src/factory/build.js";
import type { Lock } from "../../src/loop/index.js";
import { GitHubIssuesSource } from "../../src/source/github.js";

const lock: Lock = { acquire: async () => true, release: async () => {} };

function makeConfig(overrides: Partial<GhostrailConfig> = {}): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: ["factory"] } },
    agent: { kind: "claude-code", prompt: "prompts/fix.md", allowedTools: ["Read"] },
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

describe("buildBackend", () => {
  it("builds the backend named by the config", () => {
    expect(buildBackend(makeConfig())).toBeInstanceOf(LocalWorktreeBackend);
    expect(
      buildBackend(makeConfig({ backend: { kind: "container", managedCheckout: false } })),
    ).toBeInstanceOf(ContainerBackend);
  });

  it("throws for a backend not available in Phase 0", () => {
    expect(() =>
      buildBackend(makeConfig({ backend: { kind: "firecracker", managedCheckout: false } })),
    ).toThrow(/firecracker/);
  });
});

describe("buildSource", () => {
  it("builds a Linear source with a listEligible method", () => {
    const source = buildSource(makeConfig(), ctx);
    expect(typeof source.listEligible).toBe("function");
  });

  it("builds a GitHubIssuesSource for kind = github-issues", () => {
    const source = buildSource(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          eligible: { labels: ["factory"] },
        },
      }),
      ctx,
    );
    expect(source).toBeInstanceOf(GitHubIssuesSource);
  });

  it("throws for an unsupported source kind", () => {
    expect(() =>
      buildSource(
        makeConfig({
          source: { kind: "beads", team: "", eligible: { labels: [] } },
        }),
        ctx,
      ),
    ).toThrow(/beads/);
  });

  it("throws when the Linear source has no team key", () => {
    expect(() =>
      buildSource(
        makeConfig({ source: { kind: "linear", team: "", eligible: { labels: [] } } }),
        ctx,
      ),
    ).toThrow(/team/);
  });
});

describe("buildLoopDeps", () => {
  it("assembles a full set of loop deps from the config", () => {
    const deps = buildLoopDeps(makeConfig(), ctx);
    expect(deps.repoPath).toBe("/repo");
    expect(deps.backend.kind).toBe("local-worktree");
    expect(typeof deps.source.listEligible).toBe("function");
    expect(typeof deps.agent.run).toBe("function");
    expect(typeof deps.gate.run).toBe("function");
    expect(typeof deps.publisher.openPullRequest).toBe("function");
    expect(deps.lock).toBe(lock);
  });
});

describe("buildRespondDeps", () => {
  it("forwards respond.allowedAuthors and respond.allowedAssociations when configured", () => {
    const { config } = buildRespondDeps(
      makeConfig({
        respond: {
          prompt: "prompts/respond.md",
          ignoreAuthors: [],
          allowedAuthors: ["contractor-1"],
          allowedAssociations: ["OWNER", "CONTRIBUTOR"],
        },
      }),
      ctx,
    );
    expect(config.allowedAuthors).toEqual(["contractor-1"]);
    expect(config.allowedAssociations).toEqual(["OWNER", "CONTRIBUTOR"]);
  });

  it("wires ctx.lock onto respond deps", () => {
    const { deps } = buildRespondDeps(makeConfig(), ctx);
    expect(deps.lock).toBe(lock);
  });
});

describe("buildReleaseDeps", () => {
  it("wires ctx.lock onto release deps", () => {
    const { deps } = buildReleaseDeps(
      makeConfig({ release: { prompt: "prompts/release.md" } }),
      ctx,
    );
    expect(deps.lock).toBe(lock);
  });
});

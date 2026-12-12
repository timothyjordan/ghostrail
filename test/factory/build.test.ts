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
  buildTriageDeps,
} from "../../src/factory/build.js";
import type { Lock } from "../../src/loop/index.js";
import { GitHubIssuesSource } from "../../src/source/github.js";

const lock: Lock = { acquire: async () => true, release: async () => {} };

interface GraphqlCall {
  query: string;
  variables: Record<string, unknown>;
}

/** Fake `fetch` for LinearSource GraphQL calls that records each operation and variables. */
function makeLinearFetch(states: Array<{ id: string; name: string }>): {
  fetchImpl: typeof fetch;
  calls: GraphqlCall[];
} {
  const calls: GraphqlCall[] = [];
  let currentStateId: string | null = null;
  let currentAssigneeId: string | null = null;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as GraphqlCall;
    calls.push(body);
    let data: Record<string, unknown>;
    if (body.query.includes("EligibleIssues")) {
      data = {
        issues: {
          nodes: [{ id: "uuid-1", identifier: "TJ-1", title: "Sample issue" }],
        },
      };
    } else if (body.query.includes("Bootstrap")) {
      data = {
        viewer: { id: "bot-1" },
        workflowStates: { nodes: states },
      };
    } else if (body.query.includes("IssueClaimState")) {
      const state = states.find((s) => s.id === currentStateId) ?? null;
      data = {
        issue: {
          id: "uuid-1",
          state: state === null ? null : { id: state.id, name: state.name },
          assignee: currentAssigneeId === null ? null : { id: currentAssigneeId },
        },
      };
    } else if (body.query.includes("IssueUpdate")) {
      const input = body.variables.input as
        | { stateId?: string; assigneeId?: string | null }
        | undefined;
      if (typeof input?.stateId === "string") {
        currentStateId = input.stateId;
      }
      if (input !== undefined && "assigneeId" in input) {
        currentAssigneeId = input.assigneeId ?? null;
      }
      data = { issueUpdate: { success: true } };
    } else {
      throw new Error(`unexpected GraphQL query: ${body.query}`);
    }
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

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

  it("forwards inProgressState and resetState to LinearSource", async () => {
    const { fetchImpl, calls } = makeLinearFetch([
      { id: "s-working", name: "Working" },
      { id: "s-attention", name: "Needs Attention" },
      { id: "s-todo", name: "Todo" },
    ]);
    const source = buildSource(
      makeConfig({
        source: {
          kind: "linear",
          team: "TJ",
          inProgressState: "Working",
          resetState: "Needs Attention",
          eligible: { state: "Todo", labels: ["factory"] },
        },
      }),
      { ...ctx, fetchImpl },
    );

    const [item] = await source.listEligible();
    expect(item).toBeDefined();
    if (item === undefined) return;
    expect(await source.claim(item)).toBe(true);
    await source.reset(item);

    const updates = calls.filter((c) => c.query.includes("IssueUpdate"));
    expect(updates).toHaveLength(2);
    expect(updates[0]?.variables.input).toEqual({ stateId: "s-working", assigneeId: "bot-1" });
    expect(updates[1]?.variables.input).toEqual({ stateId: "s-attention", assigneeId: null });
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

  it("forwards inProgressLabel and humanAssignee (with review.notifyAssignee fallback) to GitHubIssuesSource", async () => {
    const calls: string[][] = [];
    const ghRunner = async (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === "api" && args[1] === "user") {
        return { exitCode: 0, stdout: "factory-bot\n", stderr: "" };
      }
      if (args[0] === "issue" && args[1] === "view") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ author: { login: "author" }, assignees: [], labels: [] }),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const explicitSource = buildSource(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          inProgressLabel: "in-progress",
          humanAssignee: "lead-dev",
          eligible: { labels: ["factory"] },
        },
        review: {
          waitForCi: true,
          reviewers: [],
          maxFixAttempts: 2,
          openAsDraftUntilGreen: false,
          settleWindowMs: 0,
          notifyAssignee: "fallback-dev",
        },
      }),
      { ...ctx, ghRunner },
    );
    expect(await explicitSource.claim({ id: "GH-7", title: "Fix" })).toBe(true);
    await explicitSource.reassignToHuman({ id: "GH-7", title: "Fix" });

    const editCalls = calls.filter((c) => c[0] === "issue" && c[1] === "edit");
    expect(editCalls[0]).toContain("--add-label");
    expect(editCalls[0]).toContain("in-progress");
    expect(editCalls[1]).toContain("--add-assignee");
    expect(editCalls[1]).toContain("lead-dev");
    expect(editCalls[1]).toContain("--remove-label");
    expect(editCalls[1]).toContain("in-progress");

    calls.length = 0;
    const fallbackSource = buildSource(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          eligible: { labels: ["factory"] },
        },
        review: {
          waitForCi: true,
          reviewers: [],
          maxFixAttempts: 2,
          openAsDraftUntilGreen: false,
          settleWindowMs: 0,
          notifyAssignee: "fallback-dev",
        },
      }),
      { ...ctx, ghRunner },
    );
    await fallbackSource.reassignToHuman({ id: "GH-8", title: "Blocked" });
    const fallbackEdit = calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(fallbackEdit).toContain("--add-assignee");
    expect(fallbackEdit).toContain("fallback-dev");

    // Single-account setup under assignee = "unassigned": when viewer equals
    // notifyAssignee, reassignToHuman keeps maintainer assigned and removes in-progress
    // while preserving the queue label so dependent blockers stay in scope.
    calls.length = 0;
    const singleAccountRunner = async (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === "api" && args[1] === "user") {
        return { exitCode: 0, stdout: "maintainer\n", stderr: "" };
      }
      if (args[0] === "issue" && args[1] === "view") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            author: { login: "maintainer" },
            assignees: [{ login: "maintainer" }],
            labels: [{ name: "factory" }, { name: "in-progress" }],
          }),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const singleAccountSource = buildSource(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          inProgressLabel: "in-progress",
          eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
        },
        review: {
          waitForCi: true,
          reviewers: [],
          maxFixAttempts: 2,
          openAsDraftUntilGreen: false,
          settleWindowMs: 0,
          notifyAssignee: "maintainer",
        },
      }),
      { ...ctx, ghRunner: singleAccountRunner },
    );
    await singleAccountSource.reassignToHuman({ id: "GH-9", title: "Blocked single-account" });
    const singleAccountEdit = calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(singleAccountEdit).toEqual([
      "issue",
      "edit",
      "9",
      "--remove-label",
      "in-progress",
      "--repo",
      "owner/repo",
    ]);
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

  it("forwards ctx.repoSlug to GitHubPublisher", () => {
    const deps = buildLoopDeps(makeConfig(), { ...ctx, repoSlug: "acme/app" });
    expect((deps.publisher as unknown as { repoSlug?: string }).repoSlug).toBe("acme/app");
  });
});

describe("buildTriageDeps", () => {
  it("forwards inProgressState, keeps triage resetState tied to triage.eligible.state, and wires shared history", async () => {
    const { fetchImpl, calls } = makeLinearFetch([
      { id: "s-triaging", name: "Triaging" },
      { id: "s-todo", name: "Todo" },
      { id: "s-backlog", name: "Backlog" },
    ]);
    const deps = buildTriageDeps(
      makeConfig({
        source: {
          kind: "linear",
          team: "TJ",
          inProgressState: "Triaging",
          resetState: "Todo",
          eligible: { state: "Todo", labels: ["factory"] },
        },
        triage: {
          prompt: "prompts/triage.md",
          eligible: { state: "Backlog", labels: ["triage"] },
        },
      }),
      { ...ctx, fetchImpl },
    );

    expect(deps.events).toBeDefined();
    expect(deps.history).toBe(deps.events);

    const [item] = await deps.source.listEligible();
    expect(item).toBeDefined();
    if (item === undefined) return;
    expect(await deps.source.claim(item)).toBe(true);
    await deps.source.reset(item);

    const updates = calls.filter((c) => c.query.includes("IssueUpdate"));
    expect(updates).toHaveLength(2);
    expect(updates[0]?.variables.input).toEqual({ stateId: "s-triaging", assigneeId: "bot-1" });
    expect(updates[1]?.variables.input).toEqual({ stateId: "s-backlog", assigneeId: null });
  });

  it("builds a GitHubIssuesSource triage source for kind = github-issues and wires decompose labels", async () => {
    const calls: string[][] = [];
    const ghRunner = async (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === "api" && args[1] === "user") {
        return { exitCode: 0, stdout: "factory-bot\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const deps = buildTriageDeps(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          inProgressLabel: "in-progress",
          eligible: { state: "open", labels: ["factory"] },
        },
        triage: {
          prompt: "prompts/triage.md",
          eligible: { state: "open", labels: ["triage"], assignee: "unassigned" },
        },
        review: {
          waitForCi: true,
          reviewers: [],
          maxFixAttempts: 2,
          openAsDraftUntilGreen: false,
          settleWindowMs: 0,
          notifyAssignee: "maintainer",
        },
      }),
      { ...ctx, ghRunner },
    );

    expect(deps.source).toBeInstanceOf(GitHubIssuesSource);
    await deps.source.markDecomposed({ id: "GH-10", title: "Parent" });
    const edit = calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(edit).toContain("--remove-label");
    expect(edit).toContain("triage");
    expect(edit).toContain("in-progress");
    expect(edit).toContain("--repo");
    expect(edit).toContain("owner/repo");

    // When triage queue is assigned to "me", markDecomposed unassigns without stripping labels.
    calls.length = 0;
    const assignedDeps = buildTriageDeps(
      makeConfig({
        source: {
          kind: "github-issues",
          team: "",
          repo: "owner/repo",
          eligible: { state: "open", labels: ["factory"] },
        },
        triage: {
          prompt: "prompts/triage.md",
          eligible: { state: "open", labels: ["triage"], assignee: "me" },
        },
      }),
      { ...ctx, ghRunner },
    );
    await assignedDeps.source.markDecomposed({ id: "GH-11", title: "Parent 2" });
    const assignedEdit = calls.find((c) => c[0] === "issue" && c[1] === "edit");
    expect(assignedEdit).not.toContain("--remove-label");
  });

  it("throws for an unsupported triage source kind", () => {
    expect(() =>
      buildTriageDeps(
        makeConfig({
          source: { kind: "beads", team: "", eligible: { labels: [] } },
          triage: {
            prompt: "prompts/triage.md",
            eligible: { labels: ["triage"] },
          },
        }),
        ctx,
      ),
    ).toThrow(/beads/);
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

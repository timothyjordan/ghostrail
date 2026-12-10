import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

/**
 * Spec under test: specs/unlimited-guardrail-budget.spec.md (TJ-1581).
 *
 * `budget_usd_per_item = "unlimited"` means the agent runs with no
 * `--max-budget-usd` flag at all, not a very large one.
 */

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

function fakeBackend(claudeArgs: string[][]): Backend {
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[]) => {
    const target =
      command[0] === "cat"
        ? command[1]
        : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
          ? command[4]
          : undefined;
    if (target === "p.md") return ok("work on {{id}}");
    if (target?.endsWith("result.json")) {
      return { ...ok(), exitCode: 1 };
    }
    if (command[0] === "claude") {
      claudeArgs.push([...command]);
      return { ...ok('{"status":"noop"}'), exitCode: 0 };
    }
    return ok();
  });
  return {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: "w",
      backend: "fake",
      ref: "/w",
      branch: spec.branch,
    }),
    exec,
    stream: async () => ok(),
    teardown: async () => {},
  };
}

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "p.md", allowedTools: ["Read"] };

function ctx(backend: Backend, guardrails: Guardrails): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-1", title: "Bug" },
    agent: agentConfig,
    guardrails,
  };
}

describe("ClaudeCodeAgent: unlimited budget_usd_per_item", () => {
  it("passes --max-budget-usd for a finite budget", async () => {
    const calls: string[][] = [];
    const guardrails: Guardrails = {
      maxItemsPerRun: 1,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    };
    await new ClaudeCodeAgent().run(ctx(fakeBackend(calls), guardrails));

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--max-budget-usd");
    expect(calls[0]?.[calls[0].indexOf("--max-budget-usd") + 1]).toBe("3");
  });

  it("omits --max-budget-usd entirely when the budget is unlimited", async () => {
    const calls: string[][] = [];
    const guardrails: Guardrails = {
      maxItemsPerRun: 1,
      budgetUsdPerItem: "unlimited",
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    };
    await new ClaudeCodeAgent().run(ctx(fakeBackend(calls), guardrails));

    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--max-budget-usd");
  });
});

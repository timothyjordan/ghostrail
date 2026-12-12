import { describe, expect, it } from "vitest";
import { claudeCodeConnector } from "../../../src/agent/connectors/claude-code.js";
import type { ExecResult } from "../../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../../src/config/schema.js";

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 2.5,
  timeoutMs: 60_000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 60_000,
  concurrency: 1,
};

const baseAgent: AgentConfig = {
  kind: "claude-code",
  prompt: "prompts/resolve-issue.md",
  allowedTools: ["Read", "Edit"],
};

const execResult = (overrides: Partial<ExecResult> = {}): ExecResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  durationMs: 10,
  timedOut: false,
  ...overrides,
});

describe("claudeCodeConnector", () => {
  it("declares expected capabilities", () => {
    expect(claudeCodeConnector.kind).toBe("claude-code");
    expect(claudeCodeConnector.capabilities).toEqual({
      selfSandboxed: true,
      supportsBudgetUsd: true,
      supportsAllowedTools: true,
      supportsDisallowedTools: true,
      supportsModel: true,
      defaultBinary: "claude",
      authEnvVars: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
    });
  });

  it("builds deterministic argv supporting binary, model, profileDir, and extraArgs", () => {
    const inv = claudeCodeConnector.buildInvocation({
      prompt: "Fix bug",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: {
        ...baseAgent,
        binary: "/opt/bin/claude",
        model: "claude-sonnet-4-5",
        extraArgs: ["--verbose"],
      },
      guardrails,
      profileDir: "/prof",
    });

    expect(inv.command).toEqual([
      "/opt/bin/claude",
      "-p",
      "Fix bug",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      ".",
      "--settings",
      "/prof/.claude/settings.json",
      "--allowedTools",
      "Read,Edit",
      "--max-budget-usd",
      "2.5",
      "--model",
      "claude-sonnet-4-5",
      "--verbose",
    ]);
    expect(inv.env).toEqual({
      HOME: "/prof",
      CLAUDE_CONFIG_DIR: "/prof/.claude",
    });
    expect(inv.stdin).toBeUndefined();
  });

  it("parses cost, spokenReason, and failureSummary from JSON output", () => {
    const okOut = claudeCodeConnector.parseOutput(
      execResult({ stdout: '{"result":"done reviewing","total_cost_usd":0.18}' }),
    );
    expect(okOut).toEqual({ costUsd: 0.18, spokenReason: "done reviewing" });

    const failOut = claudeCodeConnector.parseOutput(
      execResult({ exitCode: 1, stderr: "Not logged in" }),
    );
    expect(failOut.failureSummary).toContain("claude exited 1");
    expect(failOut.failureSummary).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("classifies probe results for pass, 401 invalid bearer token, missing binary, and generic failure", () => {
    expect(claudeCodeConnector.classifyProbeResult(execResult({ exitCode: 0 }))).toEqual({
      status: "pass",
      detail: "claude -p answered",
    });

    const invalid = claudeCodeConnector.classifyProbeResult(
      execResult({ exitCode: 1, stdout: '{"result":"401 Invalid bearer token"}' }),
    );
    expect(invalid.status).toBe("fail");
    expect(invalid.detail).toContain("401 Invalid bearer token");
    expect(invalid.fix).toContain("claude setup-token");

    const missing = claudeCodeConnector.classifyProbeResult(
      execResult({ exitCode: 127, stderr: "spawn claude ENOENT" }),
    );
    expect(missing.status).toBe("fail");
    expect(missing.detail).toContain("not found");

    const other = claudeCodeConnector.classifyProbeResult(
      execResult({ exitCode: 1, stderr: "network timeout" }),
    );
    expect(other.status).toBe("fail");
    expect(other.detail).toContain("network timeout");
  });
});

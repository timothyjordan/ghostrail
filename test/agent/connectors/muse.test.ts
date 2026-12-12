import { describe, expect, it } from "vitest";
import { museConnector } from "../../../src/agent/connectors/muse.js";
import type { ExecResult } from "../../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../../src/config/schema.js";

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 60_000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 60_000,
  concurrency: 1,
};

const baseAgent: AgentConfig = {
  kind: "muse",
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

describe("museConnector", () => {
  it("declares expected capabilities with default binary muse", () => {
    expect(museConnector.kind).toBe("muse");
    expect(museConnector.capabilities).toEqual({
      selfSandboxed: true,
      supportsBudgetUsd: false,
      supportsAllowedTools: false,
      supportsDisallowedTools: false,
      supportsModel: true,
      defaultBinary: "muse",
      authEnvVars: ["MUSE_API_KEY"],
    });
  });

  it("builds deterministic argv using --prompt-file, --trust-workspace, --no-session-log, binary, model, and extraArgs", () => {
    const inv = museConnector.buildInvocation({
      prompt: "Fix test",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: {
        ...baseAgent,
        binary: "/usr/local/bin/muse",
        model: "muse-large",
        extraArgs: ["--reasoning-effort", "high", "--max-model-steps", "40"],
      },
      guardrails,
    });

    expect(inv.command).toEqual([
      "/usr/local/bin/muse",
      "exec",
      "--json",
      "--prompt-file",
      ".ghostrail/prompt.md",
      "--trust-workspace",
      "--no-session-log",
      "--yolo",
      "--model",
      "muse-large",
      "--reasoning-effort",
      "high",
      "--max-model-steps",
      "40",
    ]);
    expect(inv.stdin).toBeUndefined();
  });

  it("parses Muse JSONL assistant responses, cost metadata, and error events", () => {
    const okStream = [
      '{"type":"session.started"}',
      '{"type":"assistant_message","text":"Checked files; already fixed"}',
      '{"type":"result","total_cost_usd":0.12,"result":"Checked files; already fixed"}',
    ].join("\n");

    expect(museConnector.parseOutput(execResult({ stdout: okStream }))).toEqual({
      costUsd: 0.12,
      spokenReason: "Checked files; already fixed",
    });

    const errStream = '{"type":"error","message":"workspace rejected"}\n';
    expect(museConnector.parseOutput(execResult({ exitCode: 1, stdout: errStream }))).toEqual({
      failureSummary: "muse exited 1: workspace rejected",
    });
  });

  it("builds probe invocation and classifies pass, auth error, missing binary, and network warning", () => {
    const probe = museConnector.buildProbeInvocation(baseAgent);
    expect(probe.command.slice(0, 4)).toEqual(["muse", "exec", "--json", "--no-session-log"]);

    expect(museConnector.classifyProbeResult(execResult({ exitCode: 0 }))).toEqual({
      status: "pass",
      detail: "muse exec answered",
    });

    const authFail = museConnector.classifyProbeResult(
      execResult({ exitCode: 1, stderr: "401 unauthorized: invalid api key" }),
    );
    expect(authFail.status).toBe("fail");
    expect(authFail.fix).toContain("MUSE_API_KEY");

    const missing = museConnector.classifyProbeResult(
      execResult({ exitCode: 127, stderr: "spawn muse ENOENT" }),
    );
    expect(missing.status).toBe("fail");
    expect(missing.detail).toContain("not found");

    const network = museConnector.classifyProbeResult(
      execResult({ exitCode: 1, stderr: "fetch failed: ECONNREFUSED" }),
    );
    expect(network.status).toBe("warn");
    expect(network.detail).toContain("network");
  });
});

import { describe, expect, it } from "vitest";
import { antigravityConnector } from "../../../src/agent/connectors/antigravity.js";
import type { ExecResult } from "../../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../../src/config/schema.js";

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 90_000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 60_000,
  concurrency: 1,
};

const baseAgent: AgentConfig = {
  kind: "antigravity",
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

describe("antigravityConnector", () => {
  it("declares expected capabilities with default binary agy", () => {
    expect(antigravityConnector.kind).toBe("antigravity");
    expect(antigravityConnector.capabilities).toEqual({
      selfSandboxed: true,
      supportsBudgetUsd: false,
      supportsAllowedTools: false,
      supportsDisallowedTools: false,
      supportsModel: true,
      defaultBinary: "agy",
      authEnvVars: ["GEMINI_API_KEY", "AGY_ADC_AUTH"],
    });
  });

  it("builds deterministic argv with --sandbox, --dangerously-skip-permissions, --print-timeout, model, binary, and extraArgs", () => {
    const inv = antigravityConnector.buildInvocation({
      prompt: "Solve issue",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: {
        ...baseAgent,
        binary: "/opt/bin/agy",
        model: "gemini-2.5-pro",
        extraArgs: ["--effort", "high"],
      },
      guardrails,
    });

    expect(inv.command).toEqual([
      "/opt/bin/agy",
      "-p",
      "Solve issue",
      "--output-format",
      "json",
      "--sandbox",
      "--dangerously-skip-permissions",
      "--model",
      "gemini-2.5-pro",
      "--print-timeout",
      "90s",
      "--effort",
      "high",
    ]);
    expect(inv.stdin).toBeUndefined();
  });

  it("parses clean JSON envelope response and error while keeping stderr separate on success", () => {
    const envelope = JSON.stringify({
      conversation_id: "conv-1",
      status: "SUCCESS",
      response: "No changes required",
      duration_seconds: 4.2,
      num_turns: 2,
      usage: {
        input_tokens: 100,
        output_tokens: 25,
        thinking_tokens: 50,
        cache_read_tokens: 0,
        total_tokens: 175,
      },
    });

    expect(
      antigravityConnector.parseOutput(
        execResult({ stdout: envelope, stderr: "debug diagnostic line" }),
      ),
    ).toEqual({
      spokenReason: "No changes required",
    });

    const errEnvelope = JSON.stringify({
      conversation_id: "conv-2",
      status: "ERROR",
      error: "quota exceeded",
    });
    expect(
      antigravityConnector.parseOutput(
        execResult({ exitCode: 1, stdout: errEnvelope, stderr: "secondary stderr" }),
      ),
    ).toEqual({
      failureSummary: "agy exited 1: quota exceeded",
    });

    expect(
      antigravityConnector.parseOutput(execResult({ exitCode: 1, stderr: "stderr fallback" })),
    ).toEqual({
      failureSummary: "agy exited 1: stderr fallback",
    });
  });

  it("builds sandboxed probe and classifies SUCCESS, ERROR, auth error, and missing binary", () => {
    const probe = antigravityConnector.buildProbeInvocation(baseAgent);
    expect(probe.command).toEqual(["agy", "-p", "ok", "--output-format", "json", "--sandbox"]);

    expect(
      antigravityConnector.classifyProbeResult(
        execResult({ stdout: '{"status":"SUCCESS","response":"ok"}' }),
      ),
    ).toEqual({
      status: "pass",
      detail: "agy headless probe answered",
    });

    const authFail = antigravityConnector.classifyProbeResult(
      execResult({ exitCode: 1, stdout: '{"status":"ERROR","error":"401 unauthenticated"}' }),
    );
    expect(authFail.status).toBe("fail");
    expect(authFail.fix).toContain("sign in with `agy`");
    expect(authFail.fix).toContain("GEMINI_API_KEY");
    expect(authFail.fix).toContain("AGY_ADC_AUTH=true");

    const missing = antigravityConnector.classifyProbeResult(
      execResult({ exitCode: 127, stderr: "spawn agy ENOENT" }),
    );
    expect(missing.status).toBe("fail");
    expect(missing.detail).toContain("not found");

    const nonSuccess = antigravityConnector.classifyProbeResult(
      execResult({ exitCode: 0, stdout: '{"status":"INVALID","error":"bad workspace"}' }),
    );
    expect(nonSuccess.status).toBe("fail");
    expect(nonSuccess.detail).toContain("bad workspace");
  });
});

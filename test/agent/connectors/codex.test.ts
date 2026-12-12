import { describe, expect, it } from "vitest";
import { codexConnector } from "../../../src/agent/connectors/codex.js";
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
  kind: "codex",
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

describe("codexConnector", () => {
  it("declares expected capabilities", () => {
    expect(codexConnector.kind).toBe("codex");
    expect(codexConnector.capabilities).toEqual({
      selfSandboxed: true,
      supportsBudgetUsd: false,
      supportsAllowedTools: false,
      supportsDisallowedTools: false,
      supportsModel: true,
      defaultBinary: "codex",
      authEnvVars: ["OPENAI_API_KEY"],
    });
  });

  it("builds deterministic argv with --trust, --ephemeral, --sandbox workspace-write, stdin prompt, and never --full-auto", () => {
    const inv = codexConnector.buildInvocation({
      prompt: "Implement feature X",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: baseAgent,
      guardrails,
    });

    expect(inv.command).toEqual([
      "codex",
      "exec",
      "-",
      "--json",
      "--sandbox",
      "workspace-write",
      "--trust",
      "--ephemeral",
    ]);
    expect(inv.command).not.toContain("--full-auto");
    expect(inv.stdin).toBe("Implement feature X");
  });

  it("applies binary, model, and extraArgs overrides", () => {
    const inv = codexConnector.buildInvocation({
      prompt: "Fix bug",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: {
        ...baseAgent,
        binary: "/usr/local/bin/codex",
        model: "o3",
        extraArgs: ["--reasoning-effort", "high"],
      },
      guardrails,
    });

    expect(inv.command).toEqual([
      "/usr/local/bin/codex",
      "exec",
      "-",
      "--json",
      "--sandbox",
      "workspace-write",
      "--trust",
      "--ephemeral",
      "--model",
      "o3",
      "--reasoning-effort",
      "high",
    ]);
  });

  it("parses JSONL agent_message, turn.completed usage, turn.failed, and error events", () => {
    const okStream = [
      '{"type":"thread.started","thread_id":"t1"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"First note"}}',
      '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Nothing to change"}}',
      '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":20,"output_tokens":30,"reasoning_output_tokens":10}}',
    ].join("\n");

    expect(codexConnector.parseOutput(execResult({ stdout: okStream }))).toEqual({
      spokenReason: "Nothing to change",
    });

    const failStream = [
      '{"type":"turn.started"}',
      '{"type":"turn.failed","error":{"message":"context window exceeded"}}',
    ].join("\n");

    expect(codexConnector.parseOutput(execResult({ exitCode: 1, stdout: failStream }))).toEqual({
      failureSummary: "codex exited 1: context window exceeded",
    });

    const errEvent = '{"type":"error","message":"rate limit reached"}\n';
    expect(codexConnector.parseOutput(execResult({ exitCode: 2, stdout: errEvent }))).toEqual({
      failureSummary: "codex exited 2: rate limit reached",
    });
  });

  it("builds read-only probe and classifies pass, auth error, missing binary, and generic failure", () => {
    const probe = codexConnector.buildProbeInvocation({ ...baseAgent, model: "o3" });
    expect(probe.command).toEqual([
      "codex",
      "exec",
      "-",
      "--json",
      "--sandbox",
      "read-only",
      "--ephemeral",
      "--model",
      "o3",
    ]);
    expect(probe.stdin).toBeTruthy();

    expect(codexConnector.classifyProbeResult(execResult({ exitCode: 0 }))).toEqual({
      status: "pass",
      detail: "codex exec answered",
    });

    const authFail = codexConnector.classifyProbeResult(
      execResult({ exitCode: 1, stderr: "401 Incorrect API key provided" }),
    );
    expect(authFail.status).toBe("fail");
    expect(authFail.fix).toContain("OPENAI_API_KEY");

    const missing = codexConnector.classifyProbeResult(
      execResult({ exitCode: 127, stderr: "spawn codex ENOENT" }),
    );
    expect(missing.status).toBe("fail");
    expect(missing.detail).toContain("not found");

    const generic = codexConnector.classifyProbeResult(
      execResult({ exitCode: 1, stderr: "unexpected crash" }),
    );
    expect(generic.status).toBe("fail");
    expect(generic.detail).toContain("unexpected crash");
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentConnector, ConnectorOutput } from "../../src/agent/connector.js";
import { HeadlessAgentRunner, PROMPT_PATH, RESULT_PATH } from "../../src/agent/runner.js";
import type { Backend, ExecOptions, ExecResult, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/schema.js";
import type { AgentContext } from "../../src/loop/ports.js";

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

const agentConfig: AgentConfig = {
  kind: "codex",
  prompt: "prompts/work.md",
  allowedTools: ["Read"],
};

function fakeConnector(
  overrides: {
    supportsBudgetUsd?: boolean;
    stdin?: string;
    parsed?: ConnectorOutput;
  } = {},
): AgentConnector {
  return {
    kind: "codex",
    capabilities: {
      selfSandboxed: true,
      supportsBudgetUsd: overrides.supportsBudgetUsd ?? false,
      supportsAllowedTools: false,
      supportsDisallowedTools: false,
      supportsModel: true,
      defaultBinary: "fake-agent",
      authEnvVars: ["FAKE_KEY"],
    },
    buildInvocation(opts) {
      return {
        command: ["fake-agent", "--file", opts.promptFilePath],
        env: { EXTRA_FLAG: "1" },
        ...(overrides.stdin !== undefined ? { stdin: overrides.stdin } : { stdin: opts.prompt }),
      };
    },
    parseOutput() {
      return overrides.parsed ?? {};
    },
    buildProbeInvocation() {
      return { command: ["fake-agent", "--version"] };
    },
    classifyProbeResult() {
      return { status: "pass", detail: "ok" };
    },
  };
}

interface FakeBackendConfig {
  promptContent?: string;
  resultContent?: string;
  agentResult?: ExecResult;
}

function fakeBackend(cfg: FakeBackendConfig = {}) {
  const calls: { command: readonly string[]; options?: ExecOptions }[] = [];
  const exec = vi.fn(
    async (
      _ws: Workspace,
      command: readonly string[],
      options?: ExecOptions,
    ): Promise<ExecResult> => {
      calls.push({ command, options });
      const target =
        command[0] === "cat"
          ? command[1]
          : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
            ? command[4]
            : undefined;
      if (target === agentConfig.prompt) {
        if (cfg.promptContent === undefined) return { ...ok(), exitCode: 1 };
        return ok(cfg.promptContent);
      }
      if (target === RESULT_PATH) {
        if (cfg.resultContent === undefined) return { ...ok(), exitCode: 1 };
        return ok(cfg.resultContent);
      }
      if (command[0] === "fake-agent") {
        return cfg.agentResult ?? ok();
      }
      return ok();
    },
  );
  const backend: Backend = {
    kind: "fake",
    provision: async () => ({ id: "w", backend: "fake", ref: "/w", branch: "b" }),
    exec,
    stream: async () => ok(),
    teardown: async () => {},
  };
  return { backend, calls };
}

function makeCtx(backend: Backend, customGuardrails: Guardrails = guardrails): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-42", title: "Fix parser" },
    agent: agentConfig,
    guardrails: customGuardrails,
  };
}

describe("HeadlessAgentRunner", () => {
  let hostDir: string;

  beforeEach(async () => {
    hostDir = await mkdtemp(join(tmpdir(), "ghostrail-runner-"));
  });

  afterEach(async () => {
    await rm(hostDir, { recursive: true, force: true });
  });

  it("returns done outcome with spend attached and stages .ghostrail/prompt.md", async () => {
    const { backend, calls } = fakeBackend({
      promptContent: "Work on {{id}}: {{title}}",
      resultContent: '{"status":"done","summary":"implemented"}',
    });
    const runner = new HeadlessAgentRunner(fakeConnector({ parsed: { costUsd: 0.42 } }), {
      promptPreamble: "UNATTENDED",
    });

    const outcome = await runner.run(makeCtx(backend));
    expect(outcome).toEqual({ status: "done", summary: "implemented", costUsd: 0.42 });

    const stageCall = calls.find(
      (c) => c.command[0] === "sh" && (c.command[2] ?? "").includes(PROMPT_PATH),
    );
    expect(stageCall).toBeDefined();

    const agentCall = calls.find((c) => c.command[0] === "fake-agent");
    expect(agentCall?.command).toEqual(["fake-agent", "--file", PROMPT_PATH]);
    expect(agentCall?.options?.stdin).toBe("UNATTENDED\n\nWork on TJ-42: Fix parser");
    expect(agentCall?.options?.env).toEqual({ EXTRA_FLAG: "1" });
    expect(agentCall?.options?.timeoutMs).toBe(1000);
  });

  it("returns blocked and failed outcomes from .ghostrail/result.json", async () => {
    const blocked = await new HeadlessAgentRunner(fakeConnector()).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          resultContent: '{"status":"blocked","questions":"Which API version?"}',
        }).backend,
      ),
    );
    expect(blocked).toEqual({ status: "blocked", questions: "Which API version?" });

    const failed = await new HeadlessAgentRunner(fakeConnector()).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          resultContent: '{"status":"failed","error":"tests red"}',
        }).backend,
      ),
    );
    expect(failed).toEqual({ status: "failed", error: "tests red" });
  });

  it("preserves explicit noop reason and recovers spokenReason when noop has no reason", async () => {
    const explicit = await new HeadlessAgentRunner(
      fakeConnector({ parsed: { spokenReason: "ignored spoken" } }),
    ).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          resultContent: '{"status":"noop","reason":"already done"}',
        }).backend,
      ),
    );
    expect(explicit).toEqual({ status: "noop", reason: "already done" });

    const recovered = await new HeadlessAgentRunner(
      fakeConnector({ parsed: { spokenReason: "nothing left to change", costUsd: 0.1 } }),
    ).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          resultContent: '{"status":"noop"}',
        }).backend,
      ),
    );
    expect(recovered).toEqual({
      status: "noop",
      reason: "nothing left to change",
      costUsd: 0.1,
    });
  });

  it("handles timeout with transient flag and preserves spend", async () => {
    const outcome = await new HeadlessAgentRunner(fakeConnector({ parsed: { costUsd: 1.25 } })).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          agentResult: { ...ok(), exitCode: 124, timedOut: true },
        }).backend,
      ),
    );
    expect(outcome).toEqual({
      status: "failed",
      error: "agent timed out",
      transient: true,
      costUsd: 1.25,
    });
  });

  it("handles non-zero exit with connector failureSummary and marks signal deaths transient", async () => {
    const nonZero = await new HeadlessAgentRunner(
      fakeConnector({ parsed: { failureSummary: "codex exited 2: rate limit" } }),
    ).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          agentResult: { ...ok(), exitCode: 2, stderr: "rate limit" },
        }).backend,
      ),
    );
    expect(nonZero).toEqual({ status: "failed", error: "codex exited 2: rate limit" });

    const killed = await new HeadlessAgentRunner(fakeConnector()).run(
      makeCtx(
        fakeBackend({
          promptContent: "go",
          agentResult: {
            ...ok(),
            exitCode: 137,
            stderr: "process was killed by signal SIGKILL\n",
            signal: "SIGKILL",
          },
        }).backend,
      ),
    );
    expect(killed).toMatchObject({ status: "failed", transient: true });
  });

  it("handles clean exit without result file using spokenReason or silent fallback", async () => {
    const withSpoken = await new HeadlessAgentRunner(
      fakeConnector({ parsed: { spokenReason: "checked code, no edits needed" } }),
    ).run(makeCtx(fakeBackend({ promptContent: "go" }).backend));
    expect(withSpoken).toEqual({ status: "noop", reason: "checked code, no edits needed" });

    const silent = await new HeadlessAgentRunner(fakeConnector()).run(
      makeCtx(fakeBackend({ promptContent: "go" }).backend),
    );
    expect(silent.status).toBe("noop");
    expect(silent.status === "noop" && silent.reason).toContain("exited cleanly without writing");
  });

  it("fails without invoking agent when prompt is missing in workspace or promptSourceDir", async () => {
    const { backend, calls } = fakeBackend({ promptContent: undefined });
    const missingWs = await new HeadlessAgentRunner(fakeConnector()).run(makeCtx(backend));
    expect(missingWs).toEqual({
      status: "failed",
      error: "could not read prompt file: prompts/work.md",
    });
    expect(calls.some((c) => c.command[0] === "fake-agent")).toBe(false);

    const missingHost = await new HeadlessAgentRunner(fakeConnector(), {
      promptSourceDir: hostDir,
    }).run(makeCtx(fakeBackend({ promptContent: "ws fallback" }).backend));
    expect(missingHost).toEqual({
      status: "failed",
      error: `could not read prompt file: ${join(hostDir, "prompts/work.md")}`,
    });
  });

  it("reads prompt from greenroom promptSourceDir when configured", async () => {
    await mkdir(join(hostDir, "prompts"), { recursive: true });
    await writeFile(join(hostDir, "prompts/work.md"), "greenroom {{id}}", "utf8");
    const { backend, calls } = fakeBackend({
      promptContent: "workspace {{id}}",
      resultContent: '{"status":"done","summary":"ok"}',
    });

    const outcome = await new HeadlessAgentRunner(fakeConnector(), {
      promptSourceDir: hostDir,
    }).run(makeCtx(backend));
    expect(outcome).toEqual({ status: "done", summary: "ok" });
    const agentCall = calls.find((c) => c.command[0] === "fake-agent");
    expect(agentCall?.options?.stdin).toContain("Unattended Ghostrail factory run instructions:");
    expect(agentCall?.options?.stdin).toContain("greenroom TJ-42");
    expect(agentCall?.options?.stdin).not.toContain("workspace TJ-42");
  });

  it("emits a single budget warning when connector lacks supportsBudgetUsd and budget is finite", async () => {
    const warnings: string[] = [];
    const runner = new HeadlessAgentRunner(fakeConnector({ supportsBudgetUsd: false }), {
      onWarning: (msg) => warnings.push(msg),
    });

    await runner.run(
      makeCtx(fakeBackend({ promptContent: "go", resultContent: '{"status":"noop"}' }).backend),
    );
    await runner.run(
      makeCtx(fakeBackend({ promptContent: "go", resultContent: '{"status":"noop"}' }).backend),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("budget");
  });

  it("scopes agent forwardEnv to connector authEnvVars on resolve pass and disables it for workspace helpers", async () => {
    const { backend, calls } = fakeBackend({
      promptContent: "work on {{id}}",
      resultContent: '{"status":"done","summary":"ok"}',
    });
    await new HeadlessAgentRunner(fakeConnector()).run(makeCtx(backend));

    const agentCall = calls.find((c) => c.command[0] === "fake-agent");
    expect(agentCall?.options?.forwardEnv).toEqual(["FAKE_KEY"]);

    const helperCalls = calls.filter((c) => c.command[0] !== "fake-agent");
    expect(helperCalls.length).toBeGreaterThan(0);
    for (const call of helperCalls) {
      expect(call.options?.forwardEnv).toBe(false);
    }
  });

  it("includes GH_TOKEN and GITHUB_TOKEN in agent forwardEnv only for release pass", async () => {
    const { backend, calls } = fakeBackend({
      promptContent: "release {{id}}",
      resultContent: '{"status":"done","summary":"released"}',
    });
    await new HeadlessAgentRunner(fakeConnector()).run({
      ...makeCtx(backend),
      passKind: "release",
    });

    const agentCall = calls.find((c) => c.command[0] === "fake-agent");
    expect(agentCall?.options?.forwardEnv).toEqual(["FAKE_KEY", "GH_TOKEN", "GITHUB_TOKEN"]);
  });
});

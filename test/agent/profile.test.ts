import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent, buildClaudeArgs } from "../../src/agent/index.js";
import type { Backend, ExecOptions, ExecResult, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

/** A backend that answers `cat` reads and records the `claude` invocation. */
function fakeBackend() {
  const calls: { cmd: readonly string[]; options?: ExecOptions }[] = [];
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[], options?: ExecOptions) => {
    calls.push({ cmd, options });
    const target =
      cmd[0] === "cat"
        ? cmd[1]
        : cmd[0] === "sh" && cmd[1] === "-c" && cmd[3] === "_"
          ? cmd[4]
          : undefined;
    if (target === "p.md") return ok("fix {{id}}");
    if (target === ".ghostrail/result.json") {
      return ok('{"status":"done","summary":"ok"}');
    }
    return ok();
  });
  const backend: Backend = {
    kind: "fake",
    provision: async () => ({ id: "w", backend: "fake", ref: "/w", branch: "b" }),
    exec,
    stream: async () => ok(),
    teardown: async () => {},
  };
  return { backend, calls };
}

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};
const agentConfig: AgentConfig = { kind: "claude-code", prompt: "p.md", allowedTools: ["Read"] };

function ctx(backend: Backend): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-1", title: "Bug" },
    agent: agentConfig,
    guardrails,
  };
}

describe("buildClaudeArgs settingsPath", () => {
  it("adds --settings when a settings path is given", () => {
    const args = buildClaudeArgs({
      prompt: "p",
      allowedTools: [],
      addDir: ".",
      settingsPath: "/x/settings.json",
    });
    const i = args.indexOf("--settings");
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe("/x/settings.json");
  });

  it("omits --settings without one", () => {
    expect(buildClaudeArgs({ prompt: "p", allowedTools: [], addDir: "." })).not.toContain(
      "--settings",
    );
  });
});

describe("ClaudeCodeAgent profile wiring", () => {
  it("runs claude against the profile: --settings + HOME/CLAUDE_CONFIG_DIR env", async () => {
    const { backend, calls } = fakeBackend();
    const outcome = await new ClaudeCodeAgent("/prof").run(ctx(backend));
    expect(outcome).toEqual({ status: "done", summary: "ok" });

    const claude = calls.find((c) => c.cmd[0] === "claude");
    expect(claude?.cmd).toContain("--settings");
    expect(claude?.cmd).toContain("/prof/.claude/settings.json");
    expect(claude?.options?.env).toEqual({ HOME: "/prof", CLAUDE_CONFIG_DIR: "/prof/.claude" });
  });

  it("runs without a profile: no --settings, no injected env", async () => {
    const { backend, calls } = fakeBackend();
    await new ClaudeCodeAgent().run(ctx(backend));
    const claude = calls.find((c) => c.cmd[0] === "claude");
    expect(claude?.cmd).not.toContain("--settings");
    expect(claude?.options?.env).toBeUndefined();
  });
});

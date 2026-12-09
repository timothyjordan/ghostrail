import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent, RESULT_PATH, buildUnattendedPreamble } from "../../src/agent/index.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

const fail = (): ExecResult => ({
  exitCode: 1,
  stdout: "",
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

describe("buildUnattendedPreamble", () => {
  it("overrides interactive git and human-approval stops for resolve, respond, and triage", () => {
    for (const passKind of ["resolve", "respond", "triage"] as const) {
      const text = buildUnattendedPreamble({
        passKind,
        resultPath: RESULT_PATH,
        hasAgentsMd: true,
      });
      expect(text).toContain("AGENTS.md");
      expect(text).toContain("do NOT run `git pull`");
      expect(text).toContain("pause to ask a human for approval");
      expect(text).toContain(RESULT_PATH);
    }
  });

  it("omits the git prohibition for release passes while keeping approval override", () => {
    const text = buildUnattendedPreamble({
      passKind: "release",
      resultPath: RESULT_PATH,
      hasAgentsMd: true,
    });
    expect(text).not.toContain("do NOT run `git pull`");
    expect(text).toContain("do NOT pause to ask a human for approval");
    expect(text).toContain("git commit, tag, and push");
    expect(text).toContain(RESULT_PATH);
  });

  it("adapts wording when AGENTS.md is absent", () => {
    const text = buildUnattendedPreamble({
      passKind: "resolve",
      resultPath: ".ghostrail/custom-result.json",
      hasAgentsMd: false,
    });
    expect(text).toContain("existing coding standards");
    expect(text).toContain(".ghostrail/custom-result.json");
  });
});

describe("ClaudeCodeAgent preamble integration", () => {
  const guardrails: Guardrails = {
    maxItemsPerRun: 1,
    budgetUsdPerItem: 3,
    timeoutMs: 1000,
    maxCostUsdPerRun: 5,
    claimTtlMs: 1000,
    concurrency: 1,
  };

  const agentConfig: AgentConfig = {
    kind: "claude-code",
    prompt: "prompts/resolve-issue.md",
    allowedTools: ["Read"],
  };

  function makeBackend(hasAgentsMd: boolean): { backend: Backend; getPrompt: () => string } {
    let capturedPrompt = "";
    const exec = vi.fn(async (_ws: Workspace, command: readonly string[]) => {
      if (command[0] === "test" && command[2] === "AGENTS.md") {
        return hasAgentsMd ? ok() : fail();
      }
      const target =
        command[0] === "cat"
          ? command[1]
          : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
            ? command[4]
            : undefined;
      if (target === "prompts/resolve-issue.md") {
        return ok("Resolve {{id}} cleanly.");
      }
      if (command[0] === "claude") {
        const idx = command.indexOf("-p");
        capturedPrompt = command[idx + 1] ?? "";
        return ok("{}");
      }
      if (target === RESULT_PATH) {
        return ok('{"status":"noop","reason":"done"}');
      }
      return ok();
    });
    const backend: Backend = {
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
    return { backend, getPrompt: () => capturedPrompt };
  }

  it("prepends the unattended preamble before the rendered prompt", async () => {
    const { backend, getPrompt } = makeBackend(true);
    const context: AgentContext = {
      backend,
      workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
      item: { id: "TJ-2116", title: "Preamble" },
      agent: agentConfig,
      guardrails,
      passKind: "resolve",
    };

    await new ClaudeCodeAgent().run(context);
    const prompt = getPrompt();
    expect(prompt).toContain("Unattended Ghostrail factory run instructions:");
    expect(prompt).toContain("do NOT run `git pull`");
    expect(prompt).toContain("Resolve TJ-2116 cleanly.");
    expect(prompt.indexOf("Unattended Ghostrail")).toBeLessThan(prompt.indexOf("Resolve TJ-2116"));
  });

  it("uses release preamble when passKind is release", async () => {
    const { backend, getPrompt } = makeBackend(false);
    const context: AgentContext = {
      backend,
      workspace: { id: "w", backend: "fake", ref: "/w", branch: "main" },
      item: { id: "release", title: "cut a release" },
      agent: agentConfig,
      guardrails,
      passKind: "release",
    };

    await new ClaudeCodeAgent().run(context);
    const prompt = getPrompt();
    expect(prompt).not.toContain("do NOT run `git pull`");
    expect(prompt).toContain("explicit release pass");
  });
});

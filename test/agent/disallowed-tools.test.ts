import { describe, expect, it, vi } from "vitest";
import { buildClaudeArgs, claudeCodeConnector } from "../../src/agent/connectors/claude-code.js";
import { codexConnector } from "../../src/agent/connectors/codex.js";
import { HeadlessAgentRunner } from "../../src/agent/runner.js";
import type { Backend, ExecResult } from "../../src/backend/types.js";
import { DEFAULT_GUARDRAILS, parseConfig, parseMergedConfig } from "../../src/config/index.js";

const BASE = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

describe("[agent].disallowed_tools", () => {
  it("parses disallowed_tools and allows it in repo-committed configs (never stripped)", () => {
    const repoToml = `${BASE}disallowed_tools = ["WebFetch", "WebSearch", "Bash(rm:*)"]\n`;
    const parsed = parseConfig(repoToml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.agent.disallowedTools).toEqual(["WebFetch", "WebSearch", "Bash(rm:*)"]);

    const stripped: string[] = [];
    const merged = parseMergedConfig(repoToml, undefined, undefined, {
      stripUntrustedRepoKeys: true,
      onStrippedRepoKeys: (keys) => stripped.push(...keys),
    });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(stripped).toEqual([]);
    expect(merged.value.agent.disallowedTools).toEqual(["WebFetch", "WebSearch", "Bash(rm:*)"]);
  });

  it("rejects non-array or empty-string disallowed_tools", () => {
    const bad = parseConfig(`${BASE}disallowed_tools = "WebFetch"\n`);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.path === "agent.disallowed_tools")).toBe(true);

    const emptyItem = parseConfig(`${BASE}disallowed_tools = ["WebFetch", ""]\n`);
    expect(emptyItem.ok).toBe(false);
    if (!emptyItem.ok) {
      expect(emptyItem.errors.some((e) => e.path === "agent.disallowed_tools")).toBe(true);
    }
  });

  it("forwards --disallowedTools comma-joined in buildClaudeArgs and claudeCodeConnector", () => {
    const args = buildClaudeArgs({
      prompt: "Go",
      allowedTools: ["Read", "Edit"],
      disallowedTools: ["WebFetch", "WebSearch"],
      addDir: ".",
    });
    const idx = args.indexOf("--disallowedTools");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("WebFetch,WebSearch");

    const omitted = buildClaudeArgs({
      prompt: "Go",
      allowedTools: ["Read"],
      disallowedTools: [],
      addDir: ".",
    });
    expect(omitted).not.toContain("--disallowedTools");

    const inv = claudeCodeConnector.buildInvocation({
      prompt: "Go",
      promptFilePath: ".ghostrail/prompt.md",
      workspaceDir: ".",
      agent: {
        kind: "claude-code",
        prompt: "prompts/run.md",
        allowedTools: ["Read"],
        disallowedTools: ["WebFetch", "NotebookEdit"],
      },
      guardrails: DEFAULT_GUARDRAILS,
    });
    expect(inv.command).toContain("--disallowedTools");
    expect(inv.command[inv.command.indexOf("--disallowedTools") + 1]).toBe("WebFetch,NotebookEdit");
  });

  it("emits a one-time warning when disallowed_tools is configured on an unsupported connector", async () => {
    const okResult: ExecResult = {
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 1,
      timedOut: false,
    };
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(),
      exec: vi.fn(async (_ws, cmd) => {
        if (cmd[0] === "sh" && cmd[2]?.includes("head -c")) {
          if (cmd[4] === "prompts/run.md") return { ...okResult, stdout: "Task" };
          if (cmd[4] === ".ghostrail/result.json") {
            return { ...okResult, stdout: JSON.stringify({ status: "done", summary: "ok" }) };
          }
        }
        return okResult;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };

    const warnings: string[] = [];
    const runner = new HeadlessAgentRunner(codexConnector, {
      onWarning: (msg) => warnings.push(msg),
    });
    const ctx = {
      backend,
      workspace: { id: "1", backend: "fake", ref: "/w", branch: "b" },
      item: { id: "TJ-1", title: "Test" },
      agent: {
        kind: "codex" as const,
        prompt: "prompts/run.md",
        allowedTools: ["Read"],
        disallowedTools: ["WebFetch"],
      },
      guardrails: { ...DEFAULT_GUARDRAILS, budgetUsdPerItem: "unlimited" as const },
    };

    await runner.run(ctx);
    await runner.run(ctx);

    const disallowedWarnings = warnings.filter((w) => w.includes("disallowed_tools"));
    expect(disallowedWarnings).toHaveLength(1);
    expect(disallowedWarnings[0]).toContain("codex");
  });
});

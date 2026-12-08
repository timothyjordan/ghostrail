import { describe, expect, it } from "vitest";
import { ClaudeCodeAgent, RESULT_PATH } from "../../src/agent/claude-code.js";
import { renderPrompt } from "../../src/agent/prompt.js";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { DEFAULT_GUARDRAILS, parseConfig } from "../../src/config/index.js";
import type { RetryContext, WorkItem } from "../../src/loop/ports.js";

const item: WorkItem = {
  id: "TJ-1575",
  title: "Retry with prior failure context",
  url: "https://linear.app/timothyjordan/issue/TJ-1575",
  description: "Preserve failed gate output on retries.",
};

const retryContext: RetryContext = {
  attemptNumber: 2,
  priorAttempts: [
    {
      attempt: 1,
      error: 'gate failed at step "pnpm lint"',
      failureKind: "persistent",
      failedStep: {
        name: "pnpm lint",
        exitCode: 1,
        stdout: "src/foo.ts:1:1 lint error",
      },
    },
  ],
};

describe("renderPrompt with retryContext (TJ-1575)", () => {
  it("replaces {{retry_context}} with empty string on first attempt", () => {
    const rendered = renderPrompt("Task {{id}}\n{{retry_context}}\nDone.", item);
    expect(rendered).toBe("Task TJ-1575\n\nDone.");
  });

  it("substitutes {{retry_context}} in place without appending a duplicate", () => {
    const rendered = renderPrompt("Task {{id}}\n\n{{retry_context}}\n\nEnd.", item, retryContext);
    expect(rendered).toContain("## Prior attempt failure (attempt 2)");
    expect(rendered).toContain("src/foo.ts:1:1 lint error");
    expect(rendered.endsWith("End.")).toBe(true);
    expect(rendered.split("## Prior attempt failure").length).toBe(2);
  });

  it("appends retry context when template has no {{retry_context}} placeholder", () => {
    const rendered = renderPrompt("Task {{id}}: {{title}}", item, retryContext);
    expect(rendered).toContain("Task TJ-1575: Retry with prior failure context");
    expect(rendered).toContain("## Prior attempt failure (attempt 2)");
    expect(rendered).toContain('gate failed at step "pnpm lint"');
    expect(rendered).toContain("src/foo.ts:1:1 lint error");
  });
});

describe("ClaudeCodeAgent retry prompt selection (TJ-1575)", () => {
  const ws: Workspace = { id: "w", backend: "stub", ref: "/w", branch: "b" };

  function stubBackend(files: Record<string, string>) {
    let claudePrompt = "";
    const backend: Backend = {
      kind: "stub",
      provision: async () => ws,
      exec: async (_ws, cmd): Promise<ExecResult> => {
        const target =
          cmd[0] === "cat"
            ? cmd[1]
            : cmd[0] === "sh" && cmd[1] === "-c" && cmd[3] === "_"
              ? cmd[4]
              : undefined;
        if (target !== undefined) {
          const content = files[target];
          return content === undefined
            ? { exitCode: 1, stdout: "", stderr: "not found", durationMs: 1, timedOut: false }
            : { exitCode: 0, stdout: content, stderr: "", durationMs: 1, timedOut: false };
        }
        if (cmd[0] === "claude") {
          const pIndex = cmd.indexOf("-p");
          claudePrompt = pIndex >= 0 ? (cmd[pIndex + 1] ?? "") : "";
          return { exitCode: 0, stdout: "{}", stderr: "", durationMs: 1, timedOut: false };
        }
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      },
      stream: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false }),
      teardown: async () => {},
    };
    return { backend, getPrompt: () => claudePrompt };
  }

  it("uses agent.prompt on first attempt even when agent.retryPrompt is configured", async () => {
    const { backend, getPrompt } = stubBackend({
      "prompts/work.md": "FIRST_TEMPLATE {{id}}",
      "prompts/retry.md": "RETRY_TEMPLATE {{id}} {{retry_context}}",
      [RESULT_PATH]: JSON.stringify({ status: "done", summary: "ok" }),
    });
    const agent = new ClaudeCodeAgent();
    await agent.run({
      backend,
      workspace: ws,
      item,
      agent: {
        kind: "claude-code",
        prompt: "prompts/work.md",
        retryPrompt: "prompts/retry.md",
        allowedTools: [],
      },
      guardrails: DEFAULT_GUARDRAILS,
    });
    expect(getPrompt()).toContain("FIRST_TEMPLATE TJ-1575");
    expect(getPrompt()).not.toContain("RETRY_TEMPLATE");
  });

  it("uses agent.retryPrompt on retry when configured", async () => {
    const { backend, getPrompt } = stubBackend({
      "prompts/work.md": "FIRST_TEMPLATE {{id}}",
      "prompts/retry.md": "RETRY_TEMPLATE {{id}}\n\n{{retry_context}}",
      [RESULT_PATH]: JSON.stringify({ status: "done", summary: "ok" }),
    });
    const agent = new ClaudeCodeAgent();
    await agent.run({
      backend,
      workspace: ws,
      item,
      agent: {
        kind: "claude-code",
        prompt: "prompts/work.md",
        retryPrompt: "prompts/retry.md",
        allowedTools: [],
      },
      guardrails: DEFAULT_GUARDRAILS,
      retryContext,
    });
    expect(getPrompt()).toContain("RETRY_TEMPLATE TJ-1575");
    expect(getPrompt()).toContain("src/foo.ts:1:1 lint error");
  });

  it("falls back to agent.prompt on retry when retryPrompt is unset and still appends context", async () => {
    const { backend, getPrompt } = stubBackend({
      "prompts/work.md": "FIRST_TEMPLATE {{id}}",
      [RESULT_PATH]: JSON.stringify({ status: "done", summary: "ok" }),
    });
    const agent = new ClaudeCodeAgent();
    await agent.run({
      backend,
      workspace: ws,
      item,
      agent: { kind: "claude-code", prompt: "prompts/work.md", allowedTools: [] },
      guardrails: DEFAULT_GUARDRAILS,
      retryContext,
    });
    expect(getPrompt()).toContain("FIRST_TEMPLATE TJ-1575");
    expect(getPrompt()).toContain("## Prior attempt failure (attempt 2)");
    expect(getPrompt()).toContain("src/foo.ts:1:1 lint error");
  });
});

describe("parseConfig [agent].retry_prompt (TJ-1575)", () => {
  it("parses optional retry_prompt and omits it when absent", () => {
    const withRetry = parseConfig(`
[factory]
name = "demo"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/work.md"
retry_prompt = "prompts/retry.md"
`);
    expect(withRetry.ok).toBe(true);
    if (withRetry.ok) {
      expect(withRetry.value.agent.retryPrompt).toBe("prompts/retry.md");
    }

    const withoutRetry = parseConfig(`
[factory]
name = "demo"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/work.md"
`);
    expect(withoutRetry.ok).toBe(true);
    if (withoutRetry.ok) {
      expect(withoutRetry.value.agent.retryPrompt).toBeUndefined();
    }
  });
});

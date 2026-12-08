import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  ProvisionSpec,
  Workspace,
} from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

/**
 * Oracle: specs/greenroom-compatibility.spec.md, "Resolving prompts outside
 * the repo".
 *
 * - `promptSourceDir` unset: the prompt is read from the workspace via the
 *   backend, exactly as before (no behavior change for a non-greenroom repo).
 * - `promptSourceDir` set: the prompt is read from the host, under that
 *   directory, and the workspace is never asked to `cat` it.
 * - a prompt missing from `promptSourceDir` fails the run naming the host
 *   path, with no fallback to the workspace.
 */

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

interface ExecCall {
  command: readonly string[];
  options?: ExecOptions;
}

function readTarget(command: readonly string[]): string | undefined {
  if (command[0] === "cat") return command[1];
  if (command[0] === "sh" && command[1] === "-c" && command[3] === "_") return command[4];
  return undefined;
}

function fakeBackend(promptFromWorkspace: string): { backend: Backend; calls: ExecCall[] } {
  const calls: ExecCall[] = [];
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[], options?: ExecOptions) => {
    calls.push({ command, options });
    const target = readTarget(command);
    if (target === "prompts/resolve-issue.md") {
      return ok(promptFromWorkspace);
    }
    if (target?.endsWith("result.json")) {
      return ok('{"status":"noop"}');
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

const agentConfig: AgentConfig = {
  kind: "claude-code",
  prompt: "prompts/resolve-issue.md",
  allowedTools: ["Read"],
};

function ctx(backend: Backend): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-1", title: "Bug" },
    agent: agentConfig,
    guardrails,
  };
}

function promptArg(calls: ExecCall[]): string {
  const call = calls.find((c) => c.command[0] === "claude");
  if (!call) throw new Error(`no \`claude\` exec recorded; got: ${JSON.stringify(calls)}`);
  const i = call.command.indexOf("-p");
  const prompt = call.command[i + 1];
  if (prompt === undefined) throw new Error("no -p argument recorded");
  return prompt;
}

describe("ClaudeCodeAgent without promptSourceDir (default, non-greenroom)", () => {
  it("reads the prompt from the workspace via the backend, as before", async () => {
    const { backend, calls } = fakeBackend("work on {{id}} (from workspace)");

    const outcome = await new ClaudeCodeAgent().run(ctx(backend));

    expect(outcome.status).toBe("noop");
    expect(promptArg(calls)).toContain("from workspace");
    expect(calls.some((c) => readTarget(c.command) === "prompts/resolve-issue.md")).toBe(true);
  });
});

describe("ClaudeCodeAgent with promptSourceDir (greenroom)", () => {
  let hostDir: string;

  beforeEach(async () => {
    hostDir = await mkdtemp(join(tmpdir(), "ghostrail-greenroom-"));
  });
  afterEach(async () => {
    await rm(hostDir, { recursive: true, force: true });
  });

  it("reads the prompt from the host directory, not the workspace", async () => {
    await mkdir(join(hostDir, "prompts"), { recursive: true });
    await writeFile(
      join(hostDir, "prompts", "resolve-issue.md"),
      "work on {{id}} (from greenroom)",
      "utf8",
    );
    // If the agent ever fell back to the workspace, this content would win
    // instead, and the assertion below would catch it.
    const { backend, calls } = fakeBackend("work on {{id}} (from workspace)");

    const outcome = await new ClaudeCodeAgent(undefined, hostDir).run(ctx(backend));

    expect(outcome.status).toBe("noop");
    expect(promptArg(calls)).toContain("from greenroom");
    expect(promptArg(calls)).not.toContain("from workspace");
    expect(calls.some((c) => readTarget(c.command) === "prompts/resolve-issue.md")).toBe(false);
  });

  it("fails naming the host path when the prompt is missing there, with no workspace fallback", async () => {
    const { backend } = fakeBackend("work on {{id}} (from workspace)");

    const outcome = await new ClaudeCodeAgent(undefined, hostDir).run(ctx(backend));

    expect(outcome.status).toBe("failed");
    expect(outcome.status === "failed" && outcome.error).toContain(
      join(hostDir, "prompts/resolve-issue.md"),
    );
  });
});

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import {
  READ_WORKSPACE_FILE_MAX_BYTES,
  READ_WORKSPACE_FILE_TIMEOUT_MS,
  RESULT_PATH,
  readWorkspaceFile,
} from "../../src/agent/runner.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import type { Backend, ExecOptions, ExecResult, Workspace } from "../../src/backend/types.js";
import { type AgentConfig, type Guardrails, parseConfig } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

const BASE_TOML = `
[factory]
name = "demo"

[source]
kind = "linear"
team = "ENG"

[agent]
kind = "claude-code"
prompt = "prompts/resolve.md"
`;

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

function makeContext(backend: Backend, workspace: Workspace, prompt: string): AgentContext {
  const agent: AgentConfig = {
    kind: "claude-code",
    prompt,
    allowedTools: ["Read"],
  };
  return {
    backend,
    workspace,
    item: { id: "TJ-2160", title: "Security test" },
    agent,
    guardrails,
  };
}

describe("parseConfig artifact and prompt path confinement (Wave 2)", () => {
  it("rejects traversal and path separators in artifacts", () => {
    for (const bad of ["../secrets.env", "sub/file.md", "sub\\\\file.md", "a..b.md", ".hidden"]) {
      const result = parseConfig(`artifacts = ["${bad}"]\n${BASE_TOML}`);
      expect(result.ok, `expected "${bad}" to be rejected`).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.path === "artifacts[0]")).toBe(true);
      }
    }
  });

  it("accepts safe single-segment artifact names", () => {
    const result = parseConfig(`artifacts = ["guide.md", "README_1-2.txt"]\n${BASE_TOML}`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.artifacts).toEqual(["guide.md", "README_1-2.txt"]);
    }
  });

  it("rejects traversal and absolute paths in agent.prompt", () => {
    for (const bad of ["../host-secret.txt", "/etc/passwd", "prompts/../../secret.txt"]) {
      const toml = BASE_TOML.replace("prompts/resolve.md", bad);
      const result = parseConfig(toml);
      expect(result.ok, `expected agent.prompt="${bad}" to be rejected`).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.path === "agent.prompt")).toBe(true);
      }
    }
  });

  it("rejects traversal and absolute paths in agent.retry_prompt", () => {
    for (const bad of ["../host-secret.txt", "/etc/passwd"]) {
      const result = parseConfig(`${BASE_TOML}retry_prompt = "${bad}"\n`);
      expect(result.ok, `expected agent.retry_prompt="${bad}" to be rejected`).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.path === "agent.retry_prompt")).toBe(true);
      }
    }
  });

  it("rejects traversal and absolute paths in respond.prompt, triage.prompt, and release.prompt", () => {
    for (const section of ["respond", "triage", "release"] as const) {
      for (const bad of ["../host-secret.txt", "/etc/passwd"]) {
        const result = parseConfig(`${BASE_TOML}\n[${section}]\nprompt = "${bad}"\n`);
        expect(result.ok, `expected ${section}.prompt="${bad}" to be rejected`).toBe(false);
        if (!result.ok) {
          expect(result.errors.some((e) => e.path === `${section}.prompt`)).toBe(true);
        }
      }
    }
  });
});

describe("HeadlessAgentRunner.readPrompt confinement", () => {
  let rootDir: string;
  let promptSourceDir: string;
  let workspaceDir: string;
  let secretFile: string;
  let backend: LocalWorktreeBackend;
  let workspace: Workspace;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "ghostrail-prompt-confinement-"));
    promptSourceDir = join(rootDir, "prompts-host");
    workspaceDir = join(rootDir, "workspace");
    secretFile = join(rootDir, "host-secret.txt");
    await mkdir(promptSourceDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(secretFile, "TOP_SECRET_VALUE", "utf8");
    backend = new LocalWorktreeBackend();
    workspace = { id: "w-sec", backend: "local-worktree", ref: workspaceDir, branch: "sec" };
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("refuses parent traversal and absolute paths in promptSourceDir", async () => {
    const agent = new ClaudeCodeAgent(undefined, promptSourceDir);

    const traversal = await agent.run(makeContext(backend, workspace, "../host-secret.txt"));
    expect(traversal.status).toBe("failed");
    expect(traversal.status === "failed" && traversal.error).toContain(
      "could not read prompt file",
    );

    const absolute = await agent.run(makeContext(backend, workspace, secretFile));
    expect(absolute.status).toBe("failed");
    expect(absolute.status === "failed" && absolute.error).toContain("could not read prompt file");
  });

  it("refuses symlink escapes in promptSourceDir", async () => {
    await symlink(secretFile, join(promptSourceDir, "escape.md"));
    await symlink(rootDir, join(promptSourceDir, "linked-dir"));
    const agent = new ClaudeCodeAgent(undefined, promptSourceDir);

    const fileEscape = await agent.run(makeContext(backend, workspace, "escape.md"));
    expect(fileEscape.status).toBe("failed");
    expect(fileEscape.status === "failed" && fileEscape.error).toContain(
      "could not read prompt file",
    );

    const dirEscape = await agent.run(
      makeContext(backend, workspace, "linked-dir/host-secret.txt"),
    );
    expect(dirEscape.status).toBe("failed");
    expect(dirEscape.status === "failed" && dirEscape.error).toContain(
      "could not read prompt file",
    );
  });

  it("refuses traversal and symlink escapes in LocalWorktreeBackend workspace", async () => {
    await symlink(secretFile, join(workspaceDir, "escape.md"));
    await symlink(rootDir, join(workspaceDir, "linked-dir"));
    const agent = new ClaudeCodeAgent();

    for (const badPrompt of [
      "../host-secret.txt",
      secretFile,
      "escape.md",
      "linked-dir/host-secret.txt",
    ]) {
      const outcome = await agent.run(makeContext(backend, workspace, badPrompt));
      expect(outcome.status, `expected "${badPrompt}" to fail`).toBe("failed");
      expect(outcome.status === "failed" && outcome.error).toContain("could not read prompt file");
    }
  });
});

describe("readWorkspaceFile symlink rejection, bounds, and timeout", () => {
  let rootDir: string;
  let workspaceDir: string;
  let secretFile: string;
  let backend: LocalWorktreeBackend;
  let workspace: Workspace;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "ghostrail-read-ws-"));
    workspaceDir = join(rootDir, "workspace");
    secretFile = join(rootDir, "host-secret.json");
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(secretFile, '{"status":"done","summary":"leaked"}', "utf8");
    backend = new LocalWorktreeBackend();
    workspace = { id: "w-read", backend: "local-worktree", ref: workspaceDir, branch: "read" };
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("refuses a symlink at .ghostrail/result.json under LocalWorktreeBackend", async () => {
    await mkdir(join(workspaceDir, ".ghostrail"), { recursive: true });
    await symlink(secretFile, join(workspaceDir, RESULT_PATH));

    const content = await readWorkspaceFile(backend, workspace, RESULT_PATH);
    expect(content).toBeUndefined();
  });

  it("refuses .ghostrail/result.json when .ghostrail is a symlinked directory", async () => {
    const outsideDir = join(rootDir, "outside-ghostrail");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(outsideDir, "result.json"), '{"status":"done"}', "utf8");
    await symlink(outsideDir, join(workspaceDir, ".ghostrail"));

    const content = await readWorkspaceFile(backend, workspace, RESULT_PATH);
    expect(content).toBeUndefined();
  });

  it("reads a regular file and caps output at READ_WORKSPACE_FILE_MAX_BYTES", async () => {
    const big = "x".repeat(READ_WORKSPACE_FILE_MAX_BYTES + 2048);
    await writeFile(join(workspaceDir, "big.txt"), big, "utf8");

    const content = await readWorkspaceFile(backend, workspace, "big.txt");
    expect(content).toBeDefined();
    expect(Buffer.byteLength(content ?? "", "utf8")).toBe(READ_WORKSPACE_FILE_MAX_BYTES);
  });

  it("passes an explicit timeoutMs and returns undefined when timedOut is true", async () => {
    const recordedOptions: (ExecOptions | undefined)[] = [];
    const exec = vi.fn(
      async (
        _ws: Workspace,
        _cmd: readonly string[],
        options?: ExecOptions,
      ): Promise<ExecResult> => {
        recordedOptions.push(options);
        return {
          exitCode: 0,
          stdout: '{"status":"done"}',
          stderr: "",
          durationMs: 10,
          timedOut: true,
        };
      },
    );
    const stubBackend: Backend = {
      kind: "stub",
      provision: async () => workspace,
      exec,
      stream: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
      }),
      teardown: async () => {},
    };

    const result = await readWorkspaceFile(stubBackend, workspace, RESULT_PATH);
    expect(result).toBeUndefined();
    expect(recordedOptions).toEqual([
      { timeoutMs: READ_WORKSPACE_FILE_TIMEOUT_MS, forwardEnv: false },
    ]);

    // Unsafe paths are rejected before invoking backend.exec at all.
    exec.mockClear();
    expect(await readWorkspaceFile(stubBackend, workspace, "../secret.txt")).toBeUndefined();
    expect(await readWorkspaceFile(stubBackend, workspace, "/etc/passwd")).toBeUndefined();
    expect(exec).not.toHaveBeenCalled();
  });
});

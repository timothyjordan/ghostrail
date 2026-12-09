import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { CommandGate, formatGateStepOutput, truncateGateOutput } from "../../src/gate/gate.js";
import { REDACTION } from "../../src/secrets/redact.js";
import { makeTestRepo } from "../support/repo.js";

function stubBackend(results: readonly Partial<ExecResult>[]): Backend {
  let index = 0;
  return {
    kind: "stub",
    provision: async () => ({ id: "w", backend: "stub", ref: "/w", branch: "b" }),
    exec: async () => {
      const next = results[index++] ?? {};
      return {
        exitCode: next.exitCode ?? 0,
        stdout: next.stdout ?? "",
        stderr: next.stderr ?? "",
        durationMs: next.durationMs ?? 1,
        timedOut: next.timedOut ?? false,
      };
    },
    stream: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false }),
    teardown: async () => {},
  };
}

// Integration: the gate runs real commands through a real local-worktree backend.
describe("CommandGate", () => {
  let repoPath: string;
  const backend = new LocalWorktreeBackend();
  const gate = new CommandGate();
  let workspace: Workspace;

  beforeAll(async () => {
    repoPath = await makeTestRepo();
    workspace = await backend.provision({ repoPath, baseBranch: "main", branch: "gate/test" });
  }, 15_000);

  afterAll(async () => {
    await backend.teardown(workspace);
    if (repoPath) await rm(repoPath, { recursive: true, force: true });
  });

  it("passes when every command exits zero and omits output from passing steps", async () => {
    const result = await gate.run({ backend, workspace, commands: ["true", "echo hi"] });
    expect(result.passed).toBe(true);
    expect(result.steps.map((s) => s.exitCode)).toEqual([0, 0]);
    expect(result.steps.map((s) => s.name)).toEqual(["true", "echo hi"]);
    for (const step of result.steps) {
      expect(typeof step.durationMs).toBe("number");
      expect(step.durationMs).toBeGreaterThanOrEqual(0);
      expect(step.stdout).toBeUndefined();
      expect(step.stderr).toBeUndefined();
    }
  });

  it("fails fast at the first non-zero command and does not run later ones", async () => {
    const result = await gate.run({
      backend,
      workspace,
      commands: ["true", "exit 2", "echo should-not-run"],
    });
    expect(result.passed).toBe(false);
    // Stopped after the failing step: only two steps recorded, not three.
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]?.exitCode).toBe(0);
    expect(result.steps[1]?.exitCode).toBe(2);
    expect(result.steps[1]?.stdout).toBeUndefined();
    expect(result.steps[1]?.stderr).toBeUndefined();
    expect(result.steps.some((s) => s.name === "echo should-not-run")).toBe(false);
  });

  it("captures stdout and stderr on the failing step while omitting passing step output", async () => {
    const result = await gate.run({
      backend,
      workspace,
      commands: [
        "echo noisy-passing-output",
        "echo 'lint error on line 4' && echo 'fatal: lint failed' >&2 && exit 1",
      ],
    });
    expect(result.passed).toBe(false);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]?.stdout).toBeUndefined();
    expect(result.steps[0]?.stderr).toBeUndefined();
    expect(result.steps[1]?.stdout).toContain("lint error on line 4");
    expect(result.steps[1]?.stderr).toContain("fatal: lint failed");
  });

  it("passes vacuously with no commands", async () => {
    const result = await gate.run({ backend, workspace, commands: [] });
    expect(result).toEqual({ passed: true, steps: [] });
  });
});

describe("CommandGate truncation and redaction", () => {
  const ws: Workspace = { id: "w", backend: "stub", ref: "/w", branch: "b" };

  it("truncates oversized failing output with head, elision marker, and tail", async () => {
    const head = "HEADER_START_MARKER\n";
    const middle = "x".repeat(1000);
    const tail = "\nTAIL_END_MARKER";
    const full = `${head}${middle}${tail}`;

    const gate = new CommandGate({ maxOutputChars: 120 });
    const result = await gate.run({
      backend: stubBackend([{ exitCode: 1, stdout: full, stderr: "" }]),
      workspace: ws,
      commands: ["pnpm test"],
    });

    const out = result.steps[0]?.stdout ?? "";
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out).toContain("HEADER_START");
    expect(out).toContain("TAIL_END_MARKER");
    expect(out).toMatch(/\.\.\. \[\d+ chars omitted\] \.\.\./);
    expect(result.steps[0]?.stderr).toBeUndefined();
  });

  it("redacts secrets from both constructor and context before storing output", async () => {
    const ctorSecret = "sk-constructor-secret-12345";
    const ctxSecret = "ghp_context_secret_67890";
    const gate = new CommandGate({ secrets: [ctorSecret] });
    const result = await gate.run({
      backend: stubBackend([
        {
          exitCode: 1,
          stdout: `failed using ${ctorSecret}`,
          stderr: `auth header ${ctxSecret}`,
        },
      ]),
      workspace: ws,
      commands: ["pnpm lint"],
      secrets: [ctxSecret],
    });

    expect(result.steps[0]?.stdout).toBe(`failed using ${REDACTION}`);
    expect(result.steps[0]?.stderr).toBe(`auth header ${REDACTION}`);
    expect(result.steps[0]?.stdout).not.toContain(ctorSecret);
    expect(result.steps[0]?.stderr).not.toContain(ctxSecret);
  });

  it("passes forwardEnv: false to backend.exec so gate commands receive zero forwarded secrets", async () => {
    const seenOptions: Array<{ forwardEnv?: readonly string[] | false; timeoutMs?: number }> = [];
    const recordingBackend: Backend = {
      kind: "stub",
      provision: async () => ws,
      exec: async (_w, _cmd, options) => {
        seenOptions.push(options ?? {});
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      },
      stream: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false }),
      teardown: async () => {},
    };
    const gate = new CommandGate();
    await gate.run({
      backend: recordingBackend,
      workspace: ws,
      commands: ["pnpm lint", "pnpm test"],
      timeoutMs: 5_000,
    });
    expect(seenOptions).toEqual([
      { forwardEnv: false, timeoutMs: 5_000 },
      { forwardEnv: false, timeoutMs: 5_000 },
    ]);
  });
});

describe("truncateGateOutput and formatGateStepOutput", () => {
  it("returns short strings unchanged", () => {
    expect(truncateGateOutput("short error", 100)).toBe("short error");
  });

  it("handles zero or tiny maxChars safely", () => {
    expect(truncateGateOutput("abcdef", 0)).toBe("");
    expect(truncateGateOutput("abcdef", 3)).toBe("abc");
  });

  it("formats stdout and stderr together or singly, and returns undefined when empty", () => {
    expect(formatGateStepOutput({})).toBeUndefined();
    expect(formatGateStepOutput({ stdout: "   ", stderr: "\n" })).toBeUndefined();
    expect(formatGateStepOutput({ stdout: "out only" })).toBe("stdout:\nout only");
    expect(formatGateStepOutput({ stderr: "err only" })).toBe("stderr:\nerr only");
    expect(formatGateStepOutput({ stdout: "out", stderr: "err" })).toBe(
      "stdout:\nout\n\nstderr:\nerr",
    );
  });
});

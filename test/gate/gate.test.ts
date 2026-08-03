import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import type { Workspace } from "../../src/backend/types.js";
import { CommandGate } from "../../src/gate/gate.js";
import { makeTestRepo } from "../support/repo.js";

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

  it("passes when every command exits zero", async () => {
    const result = await gate.run({ backend, workspace, commands: ["true", "echo hi"] });
    expect(result.passed).toBe(true);
    expect(result.steps.map((s) => s.exitCode)).toEqual([0, 0]);
    expect(result.steps.map((s) => s.name)).toEqual(["true", "echo hi"]);
    for (const step of result.steps) {
      expect(typeof step.durationMs).toBe("number");
      expect(step.durationMs).toBeGreaterThanOrEqual(0);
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
    expect(result.steps.some((s) => s.name === "echo should-not-run")).toBe(false);
  });

  it("passes vacuously with no commands", async () => {
    const result = await gate.run({ backend, workspace, commands: [] });
    expect(result).toEqual({ passed: true, steps: [] });
  });
});

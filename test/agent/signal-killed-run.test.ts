import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

/**
 * Spec under test: the "Fix" and "Acceptance" sections of TJ-1700, written from
 * the issue rather than the implementation.
 *
 * A signal killed the agent from outside. `claude --output-format json` buffers
 * its whole envelope to the end, so the run leaves nothing on stdout and writes
 * no result document. Read as a clean exit that is indistinguishable from an
 * agent that quietly decided there was nothing to do, and the engine parks the
 * item on a human instead of retrying it.
 *
 * Hand-written rather than testbotpro-generated for the same reason as
 * test/agent/noop-reason-precedence.test.ts: the subject is the adapter's
 * wiring across a backend seam, not a pure function.
 */

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

/** A backend whose `claude` invocation ends however `claudeResult` says. */
function fakeBackend(claudeResult: ExecResult): Backend {
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[]) => {
    const target =
      command[0] === "cat"
        ? command[1]
        : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
          ? command[4]
          : undefined;
    if (target === "p.md") return ok("work on {{id}}");
    // No result document: a killed run never got as far as writing one.
    if (target?.endsWith("result.json")) {
      return { ...ok(), exitCode: 1 };
    }
    if (command[0] === "claude") return claudeResult;
    return ok();
  });
  return {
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
}

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

function ctx(backend: Backend): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-1", title: "Bug" },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: ["Read"] } as AgentConfig,
    guardrails,
  };
}

/** What the backend reports for a run a signal killed partway through. */
const signalKilled: ExecResult = {
  exitCode: 137,
  stdout: "",
  stderr: "process was killed by signal SIGKILL\n",
  durationMs: 153_000,
  timedOut: false,
  signal: "SIGKILL",
};

describe("a signal-killed agent run", () => {
  it("fails rather than reporting a noop", async () => {
    const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(signalKilled)));

    // The whole point: a killed run must not read as a deliberate "no change",
    // which the engine hands to a human and never retries.
    expect(outcome.status).toBe("failed");
  });

  it("counts against the transient allowance, so the item is retried", async () => {
    const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(signalKilled)));

    // Nothing about the change the agent was making is known to be wrong, so
    // this must not spend the allowance meant for a bad change.
    expect(outcome).toMatchObject({ status: "failed", transient: true });
  });

  it("says which signal killed it, rather than reporting no reason", async () => {
    const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(signalKilled)));

    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.error).toContain("SIGKILL");
  });

  it("leaves an ordinary silent clean exit reported as a noop", async () => {
    // Same empty output, no signal: still the deliberate-noop path, unchanged.
    const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(ok())));

    expect(outcome.status).toBe("noop");
  });

  it("leaves an ordinary non-zero exit counted as persistent", async () => {
    const failed: ExecResult = { ...ok(), exitCode: 1, stderr: "the agent fell over" };

    const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(failed)));

    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.transient).toBeUndefined();
  });

  it("treats POSIX signal exit codes (129..191) without run.signal as transient (AUD-026)", async () => {
    for (const exitCode of [137, 143]) {
      const containerKilled: ExecResult = { ...ok(), exitCode, stderr: "" };
      const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(containerKilled)));
      expect(outcome).toMatchObject({ status: "failed", transient: true });
    }

    for (const exitCode of [1, 128, 192]) {
      const nonSignal: ExecResult = { ...ok(), exitCode, stderr: "error" };
      const outcome = await new ClaudeCodeAgent().run(ctx(fakeBackend(nonSignal)));
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.transient).toBeUndefined();
      }
    }
  });
});

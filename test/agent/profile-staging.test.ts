import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import { CONTAINER_PROFILE_DIR } from "../../src/backend/docker.js";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  ProvisionSpec,
  Workspace,
} from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";

/**
 * Spec under test:
 *
 *  A. `runTick` forwards `deps.claudeProfileDir` to every `backend.provision()`
 *     call as `spec.profileDir` (undefined when the dep is absent).
 *  B. `ClaudeCodeAgent` addresses the profile by the BACKEND-LOCAL path
 *     (`workspace.profilePath`), never by the host path it was constructed with.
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

/** A backend that answers workspace file reads and records every exec. */
function fakeBackend(): { backend: Backend; calls: ExecCall[] } {
  const calls: ExecCall[] = [];
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[], options?: ExecOptions) => {
    calls.push({ command, options });
    const target =
      command[0] === "cat"
        ? command[1]
        : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
          ? command[4]
          : undefined;
    if (target === "p.md") return ok("work on {{id}}");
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

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "p.md", allowedTools: ["Read"] };

function ctx(backend: Backend, profilePath?: string): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b", profilePath },
    item: { id: "TJ-1", title: "Bug" },
    agent: agentConfig,
    guardrails,
  };
}

function claudeCall(calls: ExecCall[]): ExecCall {
  const call = calls.find((c) => c.command[0] === "claude");
  if (!call) throw new Error(`no \`claude\` exec recorded; got: ${JSON.stringify(calls)}`);
  return call;
}

describe("ClaudeCodeAgent uses the backend-local profile path", () => {
  it("prefers workspace.profilePath over the host path it was constructed with", async () => {
    const { backend, calls } = fakeBackend();

    // Constructed with a HOST path, but running in a backend where the profile
    // lives somewhere else entirely (a container). The workspace path wins.
    await new ClaudeCodeAgent("/host/profile").run(ctx(backend, CONTAINER_PROFILE_DIR));

    const claude = claudeCall(calls);
    expect(claude.options?.env).toEqual({
      HOME: CONTAINER_PROFILE_DIR,
      CLAUDE_CONFIG_DIR: `${CONTAINER_PROFILE_DIR}/.claude`,
    });
    expect(claude.options?.env?.HOME).not.toBe("/host/profile");

    const i = claude.command.indexOf("--settings");
    expect(i).toBeGreaterThan(-1);
    expect(claude.command[i + 1]).toBe(`${CONTAINER_PROFILE_DIR}/.claude/settings.json`);
  });

  it("uses the host path when that is what the workspace reports (host-shared backend)", async () => {
    const { backend, calls } = fakeBackend();

    await new ClaudeCodeAgent("/host/profile").run(ctx(backend, "/host/profile"));

    const claude = claudeCall(calls);
    expect(claude.options?.env).toEqual({
      HOME: "/host/profile",
      CLAUDE_CONFIG_DIR: "/host/profile/.claude",
    });

    const i = claude.command.indexOf("--settings");
    expect(i).toBeGreaterThan(-1);
    expect(claude.command[i + 1]).toBe("/host/profile/.claude/settings.json");
  });

  it("injects no profile env and no --settings when there is no profile at all", async () => {
    const { backend, calls } = fakeBackend();

    await new ClaudeCodeAgent().run(ctx(backend, undefined));

    const claude = claudeCall(calls);
    expect(claude.command).not.toContain("--settings");
    expect(claude.options?.env?.HOME).toBeUndefined();
    expect(claude.options?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
  });
});

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: ["pnpm test"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

/** A LoopDeps whose backend records the ProvisionSpec it was handed. */
function loopDeps(claudeProfileDir?: string): { deps: LoopDeps; specs: ProvisionSpec[] } {
  const specs: ProvisionSpec[] = [];
  const backend: Backend = {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => {
      specs.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    },
    exec: async () => ok(),
    stream: async () => ok(),
    teardown: async () => {},
  };
  const deps: LoopDeps = {
    repoPath: "/repo",
    source: {
      listEligible: async () => [{ id: "TJ-1", title: "Bug" }],
      claim: async () => true,
      comment: async () => {},
      reassignToHuman: async () => {},
      listComments: async () => [],
      reset: async () => {},
    },
    backend,
    agent: { run: async () => ({ status: "noop" }) },
    gate: { run: async () => ({ passed: true, steps: [] }) },
    publisher: {
      openPullRequest: async () => ({ number: 1, url: "https://github.com/o/r/pull/1" }),
    },
    lock: { acquire: async () => true, release: async () => {} },
    claudeProfileDir,
  };
  return { deps, specs };
}

describe("runTick forwards the composed profile dir into ProvisionSpec", () => {
  it("passes deps.claudeProfileDir through as spec.profileDir", async () => {
    const { deps, specs } = loopDeps("/host/profile");

    await runTick(deps, makeConfig());

    expect(specs).toHaveLength(1);
    expect(specs[0]?.profileDir).toBe("/host/profile");
  });

  it("leaves spec.profileDir undefined when no profile dir is configured", async () => {
    const { deps, specs } = loopDeps(undefined);

    await runTick(deps, makeConfig());

    expect(specs).toHaveLength(1);
    expect(specs[0]?.profileDir).toBeUndefined();
  });
});

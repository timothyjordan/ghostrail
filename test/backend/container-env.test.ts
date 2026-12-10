import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchBranchExecOptions } from "../../src/backend/attach.js";
import {
  ContainerBackend,
  DEFAULT_NETWORK_PROVISION_TIMEOUT_MS,
  DEFAULT_PROVISION_TIMEOUT_MS,
  containerCloneExecOptions,
} from "../../src/backend/container.js";
import { CLONE_TOKEN_ENV } from "../../src/backend/git-credentials.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { ProvisionSpec, Workspace } from "../../src/backend/types.js";

/** Build a throwaway git repo on `main` with a committed MARKER.txt. */
async function makeSourceRepo(): Promise<string> {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-cenv-"));
  const steps: string[][] = [
    ["git", "-C", dir, "init", "-q", "-b", "main"],
    ["git", "-C", dir, "config", "user.email", "test@ghostrail.dev"],
    ["git", "-C", dir, "config", "user.name", "Ghostrail Test"],
    ["sh", "-c", `printf 'hello' > ${JSON.stringify(join(dir, "MARKER.txt"))}`],
    ["git", "-C", dir, "add", "-A"],
    ["git", "-C", dir, "commit", "-q", "-m", "init"],
  ];
  for (const step of steps) {
    const r = await spawnCollect(step);
    if (r.exitCode !== 0) throw new Error(`source repo setup failed: ${r.stderr.trim()}`);
  }
  return dir;
}

const sh = (script: string): string[] => ["sh", "-c", script];
const dockerAvailable = await ContainerBackend.isAvailable();

/**
 * Credential forwarding: the container inherits nothing from the host, so the
 * configured `forwardEnv` names (and only those, and only when set) must reach
 * commands run inside the container. This is how the agent and gate get their
 * secrets (ANTHROPIC_API_KEY, GH_TOKEN, ...) without baking them into the image.
 */
const suite = dockerAvailable ? describe : describe.skip;

suite("container backend env forwarding", () => {
  let source: string;
  let ws: Workspace | undefined;

  const spec = (branch: string): ProvisionSpec => ({
    repoPath: source,
    baseBranch: "main",
    branch,
    image: "alpine:3",
  });

  beforeEach(async () => {
    source = await makeSourceRepo();
  });

  afterEach(async () => {
    if (ws) {
      const backend = new ContainerBackend();
      await backend.teardown(ws);
      ws = undefined;
    }
    const { rm } = await import("node:fs/promises");
    await rm(source, { recursive: true, force: true });
  });

  it("forwards a configured, set env name into exec", async () => {
    const backend = new ContainerBackend({
      forwardEnv: ["MY_SECRET"],
      env: { MY_SECRET: "s3cr3t-value" },
    });
    ws = await backend.provision(spec("work/env-set"));
    const result = await backend.exec(ws, sh('printf "%s" "$MY_SECRET"'));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("s3cr3t-value");
  }, 120_000);

  it("does not forward names that are not in forwardEnv", async () => {
    const backend = new ContainerBackend({
      forwardEnv: ["MY_SECRET"],
      env: { MY_SECRET: "s3cr3t-value", OTHER_SECRET: "should-not-leak" },
    });
    ws = await backend.provision(spec("work/env-scoped"));
    const result = await backend.exec(ws, sh('printf "[%s]" "$OTHER_SECRET"'));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("[]");
  }, 120_000);

  it("skips configured names that are unset without failing", async () => {
    const backend = new ContainerBackend({
      forwardEnv: ["MY_SECRET", "ABSENT_SECRET"],
      env: { MY_SECRET: "present" },
    });
    ws = await backend.provision(spec("work/env-absent"));
    const result = await backend.exec(ws, sh('printf "%s/%s" "$MY_SECRET" "$ABSENT_SECRET"'));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("present/");
  }, 120_000);

  it("lets a per-call env override a forwarded value", async () => {
    const backend = new ContainerBackend({
      forwardEnv: ["MY_SECRET"],
      env: { MY_SECRET: "from-host" },
    });
    ws = await backend.provision(spec("work/env-override"));
    const result = await backend.exec(ws, sh('printf "%s" "$MY_SECRET"'), {
      env: { MY_SECRET: "from-call" },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("from-call");
  }, 120_000);
});

describe("ContainerBackend.withForwardedEnv scoping", () => {
  const backend = new ContainerBackend({
    forwardEnv: ["ANTHROPIC_API_KEY", "GH_TOKEN", "GITHUB_TOKEN"],
    env: {
      ANTHROPIC_API_KEY: "sk-ant-123",
      GH_TOKEN: "ghp-123",
      UNRELATED: "nope",
    },
  });

  it("forwards all configured set secrets when forwardEnv is omitted", () => {
    const opts = backend.withForwardedEnv({});
    expect(opts.env).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-123",
      GH_TOKEN: "ghp-123",
    });
  });

  it("forwards zero host secrets when forwardEnv is false while keeping explicit env", () => {
    const opts = backend.withForwardedEnv({
      forwardEnv: false,
      env: { CUSTOM: "ok" },
    });
    expect(opts.env).toEqual({ CUSTOM: "ok" });

    const bare = backend.withForwardedEnv({ forwardEnv: false });
    expect(bare.env).toBeUndefined();
  });

  it("forwards only the intersection of configured forwardEnv and per-call allowlist", () => {
    const opts = backend.withForwardedEnv({
      forwardEnv: ["ANTHROPIC_API_KEY", "UNRELATED"],
      env: { EXTRA: "1" },
    });
    expect(opts.env).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-123",
      EXTRA: "1",
    });
  });

  it("lets explicit options.env override forwarded values", () => {
    const opts = backend.withForwardedEnv({
      forwardEnv: ["ANTHROPIC_API_KEY"],
      env: { ANTHROPIC_API_KEY: "override" },
    });
    expect(opts.env).toEqual({ ANTHROPIC_API_KEY: "override" });
  });
});

describe("ContainerBackend.buildExecInvocation host CLI env isolation", () => {
  const workspace: Workspace = {
    id: "ws-1",
    backend: "container",
    ref: "ghostrail-test",
    branch: "work/test",
  };

  it("keeps HOME out of host docker CLI child env while passing forwarded secrets by name only", () => {
    const backend = new ContainerBackend({
      forwardEnv: ["ANTHROPIC_API_KEY", "GH_TOKEN"],
      env: {
        ANTHROPIC_API_KEY: "sk-ant-super-secret",
        GH_TOKEN: "ghp_secret123",
      },
    });

    const { args, childEnv } = backend.buildExecInvocation(workspace, ["claude", "-p", "hi"], {
      env: {
        HOME: "/ghostrail-profile",
        CLAUDE_CONFIG_DIR: "/ghostrail-profile/.claude",
        DOCKER_HOST: "unix:///ignored-inside-container.sock",
        PATH: "/usr/local/bin:/usr/bin:/bin",
      },
    });

    expect(childEnv).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-super-secret",
      GH_TOKEN: "ghp_secret123",
    });
    expect(childEnv).not.toHaveProperty("HOME");
    expect(childEnv).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    expect(childEnv).not.toHaveProperty("DOCKER_HOST");
    expect(childEnv).not.toHaveProperty("PATH");

    expect(args).toEqual([
      "exec",
      "-w",
      "/work",
      "-e",
      "HOME=/ghostrail-profile",
      "-e",
      "CLAUDE_CONFIG_DIR=/ghostrail-profile/.claude",
      "-e",
      "DOCKER_HOST=unix:///ignored-inside-container.sock",
      "-e",
      "PATH=/usr/local/bin:/usr/bin:/bin",
      "-e",
      "ANTHROPIC_API_KEY",
      "-e",
      "GH_TOKEN",
      "ghostrail-test",
      "claude",
      "-p",
      "hi",
    ]);
    expect(args.join(" ")).not.toContain("sk-ant-super-secret");
    expect(args.join(" ")).not.toContain("ghp_secret123");
  });

  it("keeps per-call overrides of forwarded secret keys in childEnv and out of docker argv", () => {
    const backend = new ContainerBackend({
      forwardEnv: ["MY_SECRET"],
      env: { MY_SECRET: "from-host" },
    });

    const { args, childEnv } = backend.buildExecInvocation(workspace, ["env"], {
      env: { MY_SECRET: "from-call", HOME: "/ghostrail-profile" },
    });

    expect(childEnv).toEqual({ MY_SECRET: "from-call" });
    expect(args).toEqual([
      "exec",
      "-w",
      "/work",
      "-e",
      "HOME=/ghostrail-profile",
      "-e",
      "MY_SECRET",
      "ghostrail-test",
      "env",
    ]);
    expect(args.join(" ")).not.toContain("from-call");
    expect(args.join(" ")).not.toContain("from-host");
  });

  it("omits childEnv when only non-secret inline env is provided", () => {
    const backend = new ContainerBackend({
      forwardEnv: ["ANTHROPIC_API_KEY"],
      env: { ANTHROPIC_API_KEY: "sk-ant-secret" },
    });

    const { args, childEnv } = backend.buildExecInvocation(workspace, ["echo", "ok"], {
      forwardEnv: false,
      env: { HOME: "/ghostrail-profile" },
    });

    expect(childEnv).toBeUndefined();
    expect(args).toEqual([
      "exec",
      "-w",
      "/work",
      "-e",
      "HOME=/ghostrail-profile",
      "ghostrail-test",
      "echo",
      "ok",
    ]);
  });
});

describe("ContainerBackend provisioning timeout and non-interactive git options (AUD-020)", () => {
  it("uses 10m network timeout for clone/docker-run and 120s for fast provisioning commands, with GIT_TERMINAL_PROMPT=0", () => {
    expect(DEFAULT_PROVISION_TIMEOUT_MS).toBe(120_000);
    expect(DEFAULT_NETWORK_PROVISION_TIMEOUT_MS).toBe(600_000);
    expect(containerCloneExecOptions(undefined)).toEqual({
      timeoutMs: DEFAULT_NETWORK_PROVISION_TIMEOUT_MS,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
    expect(containerCloneExecOptions("ghp_tok", 300_000)).toEqual({
      timeoutMs: 300_000,
      env: { GIT_TERMINAL_PROMPT: "0", [CLONE_TOKEN_ENV]: "ghp_tok" },
    });
    expect(fetchBranchExecOptions("ghp_tok", DEFAULT_NETWORK_PROVISION_TIMEOUT_MS)).toEqual({
      timeoutMs: DEFAULT_NETWORK_PROVISION_TIMEOUT_MS,
      env: { GIT_TERMINAL_PROMPT: "0", [CLONE_TOKEN_ENV]: "ghp_tok" },
    });
  });

  it("passes networkProvisionTimeoutMs to repo copy-in and bundle copy-out docker cp calls while keeping provisionTimeoutMs for small calls", async () => {
    const source = await makeSourceRepo();
    const calls: { args: readonly string[]; timeoutMs: number }[] = [];
    const okResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    try {
      const backend = new ContainerBackend({
        provisionTimeoutMs: 11_000,
        networkProvisionTimeoutMs: 77_000,
        dockerRunner: async (args, timeoutMs) => {
          calls.push({ args, timeoutMs });
          // Return non-zero on bundle cp-out so pushBranch stops right after recording the cp call.
          if (args[0] === "cp" && args[1]?.includes("ghostrail-push-")) {
            return { ...okResult, exitCode: 1, stderr: "simulated stop" };
          }
          return okResult;
        },
      });
      // Stub exec for pushBranch's `git bundle create` inside the fake container.
      backend.exec = async () => okResult;

      const workspace = await backend.provision({
        repoPath: source,
        baseBranch: "main",
        branch: "fix/timeout-test",
        image: "alpine:3",
      });
      await backend.pushBranch(workspace, { branch: "fix/timeout-test" });
      await backend.teardown(workspace);

      const runCall = calls.find((c) => c.args[0] === "run");
      const repoCpIn = calls.find((c) => c.args[0] === "cp" && c.args[2]?.endsWith(":/work"));
      const bundleCpOut = calls.find(
        (c) => c.args[0] === "cp" && c.args[1]?.includes("ghostrail-push-"),
      );
      const execCalls = calls.filter((c) => c.args[0] === "exec");
      const rmCall = calls.find((c) => c.args[0] === "rm");

      expect(runCall?.timeoutMs).toBe(77_000);
      expect(repoCpIn?.timeoutMs).toBe(77_000);
      expect(bundleCpOut?.timeoutMs).toBe(77_000);
      expect(execCalls.length).toBeGreaterThan(0);
      for (const execCall of execCalls) {
        expect(execCall.timeoutMs).toBe(11_000);
      }
      expect(rmCall?.timeoutMs).toBe(11_000);
    } finally {
      const { rm } = await import("node:fs/promises");
      await rm(source, { recursive: true, force: true });
    }
  });
});

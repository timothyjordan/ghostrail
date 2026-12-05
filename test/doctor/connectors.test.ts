import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravityConnector } from "../../src/agent/connectors/antigravity.js";
import { codexConnector } from "../../src/agent/connectors/codex.js";
import { museConnector } from "../../src/agent/connectors/muse.js";
import { parseConfig } from "../../src/config/load.js";
import type { AgentKind, GhostrailConfig } from "../../src/config/schema.js";
import { agentProbeInvocation } from "../../src/doctor/probes.js";
import { runDoctor } from "../../src/doctor/run.js";

function parsedConfig(
  agentKind: AgentKind,
  backendBlock = "",
): { ok: true; value: GhostrailConfig } {
  const toml = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "x" }
[agent]
kind = "${agentKind}"
prompt = "prompts/agent.md"
[gate]
commands = ["pnpm lint"]
${backendBlock}
`;
  const parsed = parseConfig(toml);
  if (!parsed.ok) throw new Error(`fixture failed to parse: ${JSON.stringify(parsed.errors)}`);
  return parsed;
}

describe("doctor multi-connector support and isolation advisory", () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(join(tmpdir(), "ghostrail-doctor-conn-"));
    await mkdir(join(repoPath, "prompts"), { recursive: true });
    await writeFile(join(repoPath, "prompts", "agent.md"), "prompt body", "utf8");
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it("checks codex credentials and runs codex auth probe", async () => {
    const probeAgentAuth = vi.fn(async () => ({
      status: "pass" as const,
      detail: "codex exec answered",
    }));
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig("codex"),
        env: { OPENAI_API_KEY: "sk-test", LINEAR_API_KEY: "lin_test" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
        probeAgentAuth,
        probeLinearAuth: async () => ({ kind: "ok" }),
      },
    );

    expect(probeAgentAuth).toHaveBeenCalledTimes(1);
    const cred = report.checks.find((c) => c.id === "credential:codex-auth");
    expect(cred?.status).toBe("pass");
    expect(cred?.detail).toContain("OPENAI_API_KEY");
    const probe = report.checks.find((c) => c.id === "probe:codex-auth");
    expect(probe?.status).toBe("pass");
    expect(report.checks.find((c) => c.id === "backend:isolation")).toBeUndefined();
  });

  it("emits backend:isolation warning when a self-sandboxed agent is wrapped in container", async () => {
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(
          "antigravity",
          '[backend]\nkind = "container"\nimage = "ghostrail:local"\n',
        ),
        env: { ANTIGRAVITY_API_KEY: "agy-key", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );

    const isolation = report.checks.find((c) => c.id === "backend:isolation");
    expect(isolation?.status).toBe("warn");
    expect(isolation?.detail).toContain("antigravity already provides its own sandbox");
    expect(isolation?.fix).toBe('set [backend] kind = "local-worktree"');
  });

  it("builds container probe with -i and forwarded auth env for stdin-based codex connector", () => {
    const inv = agentProbeInvocation({
      connector: codexConnector,
      agent: { kind: "codex", prompt: "p.md", allowedTools: [] },
      backendKind: "container",
      image: "ghostrail:local",
      env: { OPENAI_API_KEY: "sk-123" },
    });
    expect(inv.command.slice(0, 6)).toEqual([
      "docker",
      "run",
      "--rm",
      "-i",
      "-e",
      "OPENAI_API_KEY=sk-123",
    ]);
    expect(inv.execOptions.stdin).toBeTruthy();

    const agyHost = agentProbeInvocation({
      connector: antigravityConnector,
      agent: { kind: "antigravity", prompt: "p.md", allowedTools: [] },
      backendKind: "local-worktree",
      env: { ANTIGRAVITY_API_KEY: "agy-1" },
    });
    expect(agyHost.command[0]).toBe("agy");
    expect(agyHost.execOptions.env).toEqual({ ANTIGRAVITY_API_KEY: "agy-1" });

    const museHost = agentProbeInvocation({
      connector: museConnector,
      agent: { kind: "muse", prompt: "p.md", allowedTools: [] },
      backendKind: "local-worktree",
      env: { MUSE_API_KEY: "muse-1" },
    });
    expect(museHost.command[0]).toBe("muse");
    expect(museHost.execOptions.env).toEqual({ MUSE_API_KEY: "muse-1" });
  });
});

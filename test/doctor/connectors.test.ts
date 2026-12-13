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

  it("does not emit a backend:isolation warning when a self-sandboxed agent uses container", async () => {
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(
          "antigravity",
          '[backend]\nkind = "container"\nimage = "ghostrail:local"\n',
        ),
        env: { GEMINI_API_KEY: "gem-key", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );

    expect(report.checks.find((c) => c.id === "backend:isolation")).toBeUndefined();
    const cred = report.checks.find((c) => c.id === "credential:antigravity-auth");
    expect(cred?.status).toBe("pass");
    expect(cred?.detail).toContain("GEMINI_API_KEY");
  });

  it("passes antigravity credential check on local-worktree without env vars using host agy login", async () => {
    const probeAgentAuth = vi.fn(async () => ({
      status: "pass" as const,
      detail: "agy headless probe answered",
    }));
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { LINEAR_API_KEY: "lin_test" },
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

    const cred = report.checks.find((c) => c.id === "credential:antigravity-auth");
    expect(cred?.status).toBe("pass");
    expect(cred?.detail).toContain("host `agy` login");
    const probe = report.checks.find((c) => c.id === "probe:antigravity-auth");
    expect(probe?.status).toBe("pass");
  });

  it("handles AGY_ADC_AUTH values, deprecated ANTIGRAVITY_API_KEY, and missing container credentials", async () => {
    const adcEnabled = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { AGY_ADC_AUTH: "true", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    expect(adcEnabled.checks.find((c) => c.id === "credential:antigravity-auth")).toMatchObject({
      status: "pass",
      detail: "using AGY_ADC_AUTH",
    });

    const adcDisabled = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { AGY_ADC_AUTH: "false", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    expect(adcDisabled.checks.find((c) => c.id === "credential:antigravity-auth")?.status).toBe(
      "pass",
    );
    expect(
      adcDisabled.checks.find((c) => c.id === "credential:antigravity-auth")?.detail,
    ).toContain("host `agy` login");

    const adcInvalid = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { AGY_ADC_AUTH: "maybe", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    expect(adcInvalid.checks.find((c) => c.id === "credential:antigravity-auth")?.status).toBe(
      "warn",
    );

    const adcBlank = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { AGY_ADC_AUTH: "   ", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    expect(adcBlank.checks.find((c) => c.id === "credential:antigravity-auth")?.status).toBe(
      "fail",
    );

    const deprecatedKey = await runDoctor(
      {
        repoPath,
        config: parsedConfig("antigravity"),
        env: { ANTIGRAVITY_API_KEY: "stale-key", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    const deprecatedCred = deprecatedKey.checks.find((c) => c.id === "credential:antigravity-auth");
    expect(deprecatedCred?.status).toBe("warn");
    expect(deprecatedCred?.detail).toContain("ANTIGRAVITY_API_KEY");
    expect(deprecatedCred?.fix).toContain("GEMINI_API_KEY");

    const containerNoEnv = await runDoctor(
      {
        repoPath,
        config: parsedConfig(
          "antigravity",
          '[backend]\nkind = "container"\nimage = "ghostrail:local"\n',
        ),
        env: { LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    const containerCred = containerNoEnv.checks.find((c) => c.id === "credential:antigravity-auth");
    expect(containerCred?.status).toBe("warn");
    expect(containerCred?.detail).toContain("container");

    const containerAdc = await runDoctor(
      {
        repoPath,
        config: parsedConfig(
          "antigravity",
          '[backend]\nkind = "container"\nimage = "ghostrail:local"\n',
        ),
        env: { AGY_ADC_AUTH: "true", LINEAR_API_KEY: "lin_test" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      {
        isCommitted: async () => true,
        readPackageScripts: async () => ({ lint: "biome check ." }),
      },
    );
    const containerAdcCred = containerAdc.checks.find(
      (c) => c.id === "credential:antigravity-auth",
    );
    expect(containerAdcCred?.status).toBe("warn");
    expect(containerAdcCred?.detail).toContain("ADC credentials mounted");
    expect(containerAdcCred?.fix).toContain("[backend].mounts");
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
      "OPENAI_API_KEY",
    ]);
    expect(inv.command.join(" ")).not.toContain("sk-123");
    expect(inv.execOptions.env).toEqual({ OPENAI_API_KEY: "sk-123" });
    expect(inv.execOptions.stdin).toBeTruthy();

    const agyHost = agentProbeInvocation({
      connector: antigravityConnector,
      agent: { kind: "antigravity", prompt: "p.md", allowedTools: [] },
      backendKind: "local-worktree",
      env: { GEMINI_API_KEY: "gem-1", AGY_ADC_AUTH: "true" },
    });
    expect(agyHost.command[0]).toBe("agy");
    expect(agyHost.execOptions.env).toEqual({ GEMINI_API_KEY: "gem-1", AGY_ADC_AUTH: "true" });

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

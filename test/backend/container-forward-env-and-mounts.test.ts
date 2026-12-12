import { describe, expect, it, vi } from "vitest";
import { claudeCodeConnector } from "../../src/agent/connectors/claude-code.js";
import { HeadlessAgentRunner } from "../../src/agent/runner.js";
import { ContainerBackend } from "../../src/backend/container.js";
import { dockerRunArgs, formatDockerMountArg } from "../../src/backend/docker.js";
import type { Backend, ExecOptions, ExecResult, Workspace } from "../../src/backend/types.js";
import {
  DEFAULT_GUARDRAILS,
  parseConfig,
  parseMergedConfig,
  resolveEffectiveConfig,
} from "../../src/config/index.js";
import { buildBackend, containerForwardEnv } from "../../src/factory/build.js";
import { CommandGate } from "../../src/gate/gate.js";
import { redactSecrets, secretValuesOf } from "../../src/secrets/index.js";

const BASE = `
[factory]
name = "research"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

describe("[backend].forward_env and [backend].mounts config validation", () => {
  it("accepts valid forward_env names and table/string mount specs with readonly defaulting to true", () => {
    const toml = `${BASE}
[backend]
kind = "container"
forward_env = ["LINEAR_API_KEY", "GH_TOKEN", "GA4_PROPERTY_ID", "GH_TOKEN"]
mounts = [
  "/etc/ga/key.json:/secrets/ga.json:ro",
  "~/keys/sa.json:/secrets/sa.json",
  { host = "/opt/data", container = "/mnt/data" },
  { host = "/opt/cache", container = "/mnt/cache", readonly = false },
]
`;
    const parsed = parseConfig(toml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.backend.forwardEnv).toEqual([
      "LINEAR_API_KEY",
      "GH_TOKEN",
      "GA4_PROPERTY_ID",
    ]);
    expect(parsed.value.backend.mounts).toEqual([
      { host: "/etc/ga/key.json", container: "/secrets/ga.json", readonly: true },
      { host: "~/keys/sa.json", container: "/secrets/sa.json", readonly: true },
      { host: "/opt/data", container: "/mnt/data", readonly: true },
      { host: "/opt/cache", container: "/mnt/cache", readonly: false },
    ]);
  });

  it("supports [[backend.mounts]] array-of-tables syntax", () => {
    const toml = `${BASE}
[backend]
kind = "container"

[[backend.mounts]]
host = "/srv/keys/ga.json"
container = "/secrets/ga.json"
`;
    const parsed = parseConfig(toml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.backend.mounts).toEqual([
      { host: "/srv/keys/ga.json", container: "/secrets/ga.json", readonly: true },
    ]);
  });

  it("rejects env values (KEY=VALUE) and invalid env names in forward_env", () => {
    const parsed = parseConfig(`${BASE}\n[backend]\nforward_env = ["API_KEY=secret123", "1BAD"]\n`);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.path === "backend.forward_env[0]")).toBe(true);
    expect(parsed.errors.some((e) => e.path === "backend.forward_env[1]")).toBe(true);
  });

  it("rejects reserved container/Docker env var names (HOME, PATH, DOCKER_*) in forward_env", () => {
    const parsed = parseConfig(
      `${BASE}\n[backend]\nforward_env = ["HOME", "PATH", "DOCKER_REGISTRY_TOKEN"]\n`,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.path === "backend.forward_env[0]")).toBe(true);
    expect(parsed.errors.some((e) => e.path === "backend.forward_env[1]")).toBe(true);
    expect(parsed.errors.some((e) => e.path === "backend.forward_env[2]")).toBe(true);
  });

  it.each([
    ["/workspace target", '"/host/a:/workspace:ro"'],
    ["/workspace nested target", '"/host/a:/workspace/sub:ro"'],
    ["/work target", '"/host/a:/work:ro"'],
    ["/work nested target", '"/host/a:/work/keys:ro"'],
    ["/ghostrail-profile target", '"/host/a:/ghostrail-profile/x:ro"'],
    ["/tmp target", '"/host/a:/tmp:ro"'],
    ["/tmp nested target", '"/host/a:/tmp/sub:ro"'],
    ["root target", '"/host/a:/:ro"'],
    ["parent traversal in container", '"/host/a:/secrets/../etc/passwd:ro"'],
    ["parent traversal in host", '"/host/../etc/shadow:/secrets/shadow:ro"'],
    ["relative host path", '"relative/file:/secrets/file:ro"'],
    ["invalid mount mode", '"/host/a:/secrets/a:exec"'],
    ["comma in host path", '"/host/a,readonly=false:/secrets/a:ro"'],
    ["comma in container path", '"/host/a:/secrets/a,readonly=false:ro"'],
  ])("rejects unsafe mount spec: %s", (_label, spec) => {
    const parsed = parseConfig(`${BASE}\n[backend]\nmounts = [${spec}]\n`);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.path.startsWith("backend.mounts[0]"))).toBe(true);
  });
});

describe("security boundary: repo-committed configs cannot set forward_env or mounts", () => {
  it("strips backend.forward_env and backend.mounts from repo layer with warning, while allowing them in global/deployment/greenroom", () => {
    const repoToml = `${BASE}
[backend]
kind = "container"
forward_env = ["LINEAR_API_KEY"]
mounts = ["/etc/passwd:/secrets/passwd:ro"]
`;
    const stripped: string[] = [];
    const repoOnly = parseMergedConfig(repoToml, undefined, undefined, {
      onStrippedRepoKeys: (keys) => stripped.push(...keys),
    });
    expect(repoOnly.ok).toBe(true);
    if (!repoOnly.ok) return;
    expect(stripped).toEqual(["backend.forward_env", "backend.mounts"]);
    expect(repoOnly.value.backend.forwardEnv).toBeUndefined();
    expect(repoOnly.value.backend.mounts).toBeUndefined();

    // Operator deployment layer CAN set them and wins
    const deploymentToml = `
[backend]
forward_env = ["GA4_CRED_REF", "LINEAR_API_KEY"]
mounts = ["/srv/ga.json:/secrets/ga.json:ro"]
`;
    const effective = resolveEffectiveConfig({
      repoToml,
      repoPath: "/repo/ghostrail.toml",
      repoRoot: "/repo",
      deploymentToml,
      deploymentPath: "/home/op/.config/ghostrail/repos/abc/config.toml",
    });
    expect(effective.ok).toBe(true);
    if (!effective.ok) return;
    expect(effective.value.config.backend.forwardEnv).toEqual(["GA4_CRED_REF", "LINEAR_API_KEY"]);
    expect(effective.value.config.backend.mounts).toEqual([
      { host: "/srv/ga.json", container: "/secrets/ga.json", readonly: true },
    ]);
    expect(effective.value.sources["backend.forward_env"]).toBe("deployment");
    expect(effective.value.sources["backend.mounts"]).toBe("deployment");
    expect(effective.value.warnings?.[0]).toContain("backend.forward_env");
    expect(effective.value.warnings?.[0]).toContain("backend.mounts");

    // Greenroom (outside repoRoot) allows them without stripping
    const greenroom = resolveEffectiveConfig({
      repoToml,
      repoPath: "/home/op/.config/ghostrail/greenroom/ghostrail.toml",
      repoRoot: "/repo",
    });
    expect(greenroom.ok).toBe(true);
    if (!greenroom.ok) return;
    expect(greenroom.value.config.backend.forwardEnv).toEqual(["LINEAR_API_KEY"]);
    expect(greenroom.value.warnings).toBeUndefined();
  });
});

describe("runtime wiring: docker mounts, name-only -e secrets, runner, gate, and redactSecrets", () => {
  it("formats mounts with --mount type=bind and expands ~/", () => {
    expect(
      formatDockerMountArg(
        { host: "~/keys/ga.json", container: "/secrets/ga.json", readonly: true },
        "/home/operator",
      ),
    ).toBe("type=bind,source=/home/operator/keys/ga.json,target=/secrets/ga.json,readonly");

    expect(
      formatDockerMountArg(
        { host: "/srv/cache", container: "/cache", readonly: false },
        "/home/operator",
      ),
    ).toBe("type=bind,source=/srv/cache,target=/cache");

    const args = dockerRunArgs("ghostrail-1", "ghostrail:latest", [
      { host: "/srv/ga.json", container: "/secrets/ga.json", readonly: true },
    ]);
    expect(args).toEqual([
      "run",
      "-d",
      "--name",
      "ghostrail-1",
      "-w",
      "/work",
      "--mount",
      "type=bind,source=/srv/ga.json,target=/secrets/ga.json,readonly",
      "ghostrail:latest",
      "sleep",
      "infinity",
    ]);
  });

  it("forwards operator-approved env vars via name-only -e KEY and childEnv (never inline argv)", () => {
    const forwardEnv = containerForwardEnv("claude-code", ["LINEAR_API_KEY", "CUSTOM_CRED"]);
    expect(forwardEnv).toContain("LINEAR_API_KEY");
    expect(forwardEnv).toContain("CUSTOM_CRED");

    // Default without operator override still excludes LINEAR_API_KEY
    expect(containerForwardEnv("claude-code")).not.toContain("LINEAR_API_KEY");

    const backend = new ContainerBackend({
      forwardEnv,
      env: {
        ANTHROPIC_API_KEY: "sk-ant-super-secret",
        LINEAR_API_KEY: "lin_api_secret_value",
        CUSTOM_CRED: "custom-secret-value-123",
      },
    });
    const ws: Workspace = { id: "1", backend: "container", ref: "c1", branch: "b" };
    const { args, childEnv } = backend.buildExecInvocation(ws, ["claude", "-p"], {
      forwardEnv: ["ANTHROPIC_API_KEY", "LINEAR_API_KEY", "CUSTOM_CRED"],
    });

    // Secret values MUST NOT appear anywhere in docker argv
    expect(args.join(" ")).not.toContain("sk-ant-super-secret");
    expect(args.join(" ")).not.toContain("lin_api_secret_value");
    expect(args.join(" ")).not.toContain("custom-secret-value-123");
    // Name-only -e KEY flags present
    expect(args).toContain("LINEAR_API_KEY");
    expect(args).toContain("CUSTOM_CRED");
    expect(childEnv).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-super-secret",
      LINEAR_API_KEY: "lin_api_secret_value",
      CUSTOM_CRED: "custom-secret-value-123",
    });
  });

  it("HeadlessAgentRunner passes extraForwardEnv into backend.exec", async () => {
    const capturedExecOpts: ExecOptions[] = [];
    const okResult: ExecResult = {
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 1,
      timedOut: false,
    };
    const backend: Backend = {
      kind: "container",
      provision: vi.fn(),
      exec: vi.fn(async (_ws, cmd, opts) => {
        if (cmd[0] === "sh" && cmd[2]?.includes("head -c")) {
          if (cmd[4] === "prompts/run.md") {
            return { ...okResult, stdout: "Do the task" };
          }
          if (cmd[4] === ".ghostrail/result.json") {
            return { ...okResult, stdout: JSON.stringify({ status: "done", summary: "ok" }) };
          }
        }
        if (cmd[0] === "claude") {
          capturedExecOpts.push(opts ?? {});
        }
        return okResult;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };

    const runner = new HeadlessAgentRunner(claudeCodeConnector, {
      extraForwardEnv: ["LINEAR_API_KEY", "GA4_CRED"],
    });
    await runner.run({
      backend,
      workspace: { id: "1", backend: "container", ref: "c1", branch: "b" },
      item: { id: "TJ-1", title: "Test" },
      agent: { kind: "claude-code", prompt: "prompts/run.md", allowedTools: ["Read"] },
      guardrails: DEFAULT_GUARDRAILS,
    });

    expect(capturedExecOpts).toHaveLength(1);
    expect(capturedExecOpts[0]?.forwardEnv).toEqual(
      expect.arrayContaining(["ANTHROPIC_API_KEY", "LINEAR_API_KEY", "GA4_CRED"]),
    );
  });

  it("CommandGate forwards only configured forwardEnv (and false by default)", async () => {
    const calls: ExecOptions[] = [];
    const backend: Backend = {
      kind: "container",
      provision: vi.fn(),
      exec: vi.fn(async (_ws, _cmd, opts) => {
        calls.push(opts ?? {});
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };
    const ws: Workspace = { id: "1", backend: "container", ref: "c1", branch: "b" };

    await new CommandGate().run({ backend, workspace: ws, commands: ["echo hi"] });
    expect(calls[0]?.forwardEnv).toBe(false);

    await new CommandGate({ forwardEnv: ["GA4_CRED"] }).run({
      backend,
      workspace: ws,
      commands: ["echo hi"],
    });
    expect(calls[1]?.forwardEnv).toEqual(["GA4_CRED"]);
  });

  it("registers operator-forwarded env values for redactSecrets even without secret suffix", () => {
    const env = {
      GA4_CRED: "secret-ga4-value-999",
      NORMAL_VAR: "not-forwarded-12345",
    };
    const secrets = secretValuesOf(env, ["GA4_CRED"]);
    expect(secrets).toContain("secret-ga4-value-999");
    expect(secrets).not.toContain("not-forwarded-12345");
    expect(redactSecrets("leaked secret-ga4-value-999 here", secrets)).not.toContain(
      "secret-ga4-value-999",
    );
  });

  it("buildBackend constructs ContainerBackend with configured forward_env and mounts", () => {
    const parsed = parseConfig(`${BASE}
[backend]
kind = "container"
forward_env = ["LINEAR_API_KEY"]
mounts = ["/srv/key.json:/secrets/key.json:ro"]
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const backend = buildBackend(parsed.value);
    expect(backend).toBeInstanceOf(ContainerBackend);
  });
});

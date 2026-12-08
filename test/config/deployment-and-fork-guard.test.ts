import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import {
  cmdConfig,
  cmdRespond,
  cmdRun,
  cmdTriage,
  readProjectTelemetryConfig,
} from "../../src/cli/commands.js";
import {
  checkForkSafety,
  deploymentConfigPath,
  formatEffectiveConfig,
  parseMergedConfig,
  renderForkDeploymentToml,
  repoIdForDeployment,
  resolveEffectiveConfig,
  writeDeploymentConfig,
} from "../../src/config/index.js";

const BASE_REPO_TOML = [
  "[factory]",
  'name = "upstream"',
  'base_branch = "main"',
  'source = "https://github.com/upstream/demo.git"',
  "",
  "[source]",
  'kind = "linear"',
  'team = "UP"',
  'project = "demo"',
  'eligible = { state = "Todo", label = "factory" }',
  "",
  "[agent]",
  'kind = "claude-code"',
  'prompt = "prompts/resolve-issue.md"',
  "",
  "[gate]",
  'commands = ["pnpm test:unit"]',
  "",
  "[guardrails]",
  "max_items_per_run = 3",
  "budget_usd_per_item = 50",
  'timeout = "30m"',
  "concurrency = 3",
  "",
  "[review]",
  'notify_assignee = "upstream-owner"',
].join("\n");

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("per-repo deployment config layering (TJ-2140)", () => {
  it("layers global < repo < deployment and records per-key provenance", () => {
    const globalToml = [
      "[agent]",
      'kind = "codex"',
      "[guardrails]",
      "budget_usd_per_item = 10",
      "concurrency = 1",
    ].join("\n");

    const deploymentToml = [
      "[agent]",
      'kind = "antigravity"',
      "[guardrails]",
      "budget_usd_per_item = 5",
      "concurrency = 2",
    ].join("\n");

    const res = resolveEffectiveConfig({
      repoToml: BASE_REPO_TOML,
      repoPath: "/repo/ghostrail.toml",
      globalToml,
      globalPath: "/home/u/.config/ghostrail/settings.toml",
      deploymentToml,
      deploymentPath: "/home/u/.config/ghostrail/repos/demo/config.toml",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.config.agent.kind).toBe("antigravity");
    expect(res.value.config.guardrails.budgetUsdPerItem).toBe(5);
    expect(res.value.config.guardrails.concurrency).toBe(2);
    // Repo-owned values stay intact.
    expect(res.value.config.gate.commands).toEqual(["pnpm test:unit"]);
    expect(res.value.config.factory.baseBranch).toBe("main");

    expect(res.value.sources["agent.kind"]).toBe("deployment");
    expect(res.value.sources["guardrails.budget_usd_per_item"]).toBe("deployment");
    expect(res.value.sources["gate.commands"]).toBe("repo");

    const formatted = formatEffectiveConfig(res.value);
    expect(formatted).toContain('agent.kind = "antigravity"  # deployment');
    expect(formatted).toContain('gate.commands = ["pnpm test:unit"]  # repo');
  });

  it("applies most-restrictive-wins for [telemetry].enabled across layers", () => {
    const repoOptOut = `${BASE_REPO_TOML}\n\n[telemetry]\nenabled = false\n`;
    const deployOptIn = "[telemetry]\nenabled = true\n";
    const merged = parseMergedConfig(repoOptOut, undefined, deployOptIn);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.value.telemetry?.enabled).toBe(false);
  });
});

describe("fork-safety guard (TJ-2140)", () => {
  it("refuses when committed factory.source does not match checkout origin and flags inherited upstream keys", () => {
    const res = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      originUrl: "https://github.com/forker/demo.git",
    });
    expect(res.safe).toBe(false);
    if (res.safe) return;
    expect(res.inheritedKeys).toEqual(
      expect.arrayContaining([
        "factory.source",
        "source.team",
        "source.project",
        "review.notify_assignee",
      ]),
    );
    expect(res.originSlug).toBe("forker/demo");
    expect(res.upstreamSlug).toBe("upstream/demo");
  });

  it("allows the fork once deployment config overrides the upstream bindings", () => {
    const deploymentToml = [
      renderForkDeploymentToml({
        originUrl: "https://github.com/forker/demo.git",
        originSlug: "forker/demo",
      }),
      "[review]",
      'notify_assignee = "forker"',
    ].join("\n");

    const res = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      deploymentToml,
      originUrl: "https://github.com/forker/demo.git",
    });
    expect(res.safe).toBe(true);
  });

  it("allows the upstream maintainer's own checkout when origin matches factory.source", () => {
    const res = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      originUrl: "git@github.com:upstream/demo.git",
    });
    expect(res.safe).toBe(true);
  });

  it("allows OSS github-issues repos without hardcoded source.repo or factory.source on any fork", () => {
    const ossToml = [
      "[factory]",
      'name = "demo"',
      'base_branch = "main"',
      "[source]",
      'kind = "github-issues"',
      'eligible = { state = "open", label = "factory" }',
      "[agent]",
      'kind = "claude-code"',
      'prompt = "prompts/resolve-issue.md"',
      "[gate]",
      'commands = ["pnpm test:unit"]',
      "[guardrails]",
      "max_items_per_run = 1",
      "budget_usd_per_item = 3",
      'timeout = "15m"',
    ].join("\n");

    const res = checkForkSafety({
      repoToml: ossToml,
      originUrl: "https://github.com/any-fork/demo.git",
    });
    expect(res.safe).toBe(true);
  });

  it("allows an SSH host alias or alternate host when owner/repo slug matches committed factory.source", () => {
    const resAlias = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      originUrl: "git@github-alias:upstream/demo.git",
    });
    expect(resAlias.safe).toBe(true);

    const resAltPort = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      originUrl: "ssh://git@ssh.github.com:443/upstream/demo.git",
    });
    expect(resAltPort.safe).toBe(true);
  });

  it("allows a non-fork checkout whose [source].repo points at a separate issues tracker repo", () => {
    const separateTrackerToml = [
      "[factory]",
      'name = "code"',
      'source = "https://github.com/org/code.git"',
      'base_branch = "main"',
      "[source]",
      'kind = "github-issues"',
      'repo = "org/tracker"',
      'eligible = { state = "open", label = "factory" }',
      "[agent]",
      'kind = "claude-code"',
      'prompt = "prompts/resolve-issue.md"',
      "[gate]",
      'commands = ["true"]',
      "[guardrails]",
      "max_items_per_run = 1",
      "budget_usd_per_item = 1",
      'timeout = "5m"',
    ].join("\n");

    const res = checkForkSafety({
      repoToml: separateTrackerToml,
      originUrl: "https://github.com/org/code.git",
    });
    expect(res.safe).toBe(true);
  });

  it("refuses on a fork when deployment overrides factory.source but leaves committed [source].repo pointing upstream", () => {
    const forkedGithubIssuesToml = [
      "[factory]",
      'name = "demo"',
      'source = "https://github.com/upstream/demo.git"',
      'base_branch = "main"',
      "[source]",
      'kind = "github-issues"',
      'repo = "upstream/demo"',
      'eligible = { state = "open", label = "factory" }',
      "[agent]",
      'kind = "claude-code"',
      'prompt = "prompts/resolve-issue.md"',
      "[gate]",
      'commands = ["true"]',
      "[guardrails]",
      "max_items_per_run = 1",
      "budget_usd_per_item = 1",
      'timeout = "5m"',
    ].join("\n");

    const res = checkForkSafety({
      repoToml: forkedGithubIssuesToml,
      deploymentToml: '[factory]\nsource = "https://github.com/forker/demo.git"\n',
      originUrl: "https://github.com/forker/demo.git",
    });
    expect(res.safe).toBe(false);
    if (res.safe) return;
    expect(res.inheritedKeys).toEqual(["source.repo"]);
  });
});

describe("CLI integration: ghostrail config --effective and fork refusal", () => {
  it("loads per-repo deployment overrides in cmdConfig --effective --json and refuses unconfigured forks in cmdRun", async () => {
    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-repo-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/forker/demo.git"], {
      cwd: repo,
    });
    await writeFile(join(repo, "ghostrail.toml"), BASE_REPO_TOML, "utf8");

    const env = { GHOSTRAIL_HOME: home, LINEAR_API_KEY: "lin_api_test_placeholder" };

    // Before adding a deployment override, cmdRun must refuse on the fork mismatch.
    let runErr = "";
    const runCode = await cmdRun(
      ["--repo", repo],
      {
        out: () => {},
        err: (t) => {
          runErr += t;
        },
      },
      env,
      repo,
    );
    expect(runCode).toBe(1);
    expect(runErr).toContain("refusing to run");
    expect(runErr).toContain("[factory].source");

    // Write per-repo deployment config under GHOSTRAIL_HOME/repos/<key>/config.toml.
    const repoId = repoIdForDeployment(repo, "https://github.com/forker/demo.git");
    const deployPath = deploymentConfigPath(home, repoId);
    await mkdir(join(home, "repos"), { recursive: true });
    await writeDeploymentConfig(
      deployPath,
      [
        "[factory]",
        'source = "https://github.com/forker/demo.git"',
        "[source]",
        'kind = "github-issues"',
        'repo = "forker/demo"',
        "[agent]",
        'kind = "codex"',
        "[guardrails]",
        "budget_usd_per_item = 7",
      ].join("\n"),
    );

    let cfgOut = "";
    let cfgErr = "";
    const cfgCode = await cmdConfig(
      ["--effective", "--json", "--repo", repo],
      {
        out: (t) => {
          cfgOut += t;
        },
        err: (t) => {
          cfgErr += t;
        },
      },
      env,
      repo,
    );
    expect(cfgErr).toBe("");
    expect(cfgCode).toBe(0);
    const parsed = JSON.parse(cfgOut) as {
      config: {
        agent: { kind: string };
        guardrails: { budgetUsdPerItem: number };
        source: { kind: string; repo?: string };
      };
      sources: Record<string, string>;
      paths: { deployment?: string };
    };
    expect(parsed.config.agent.kind).toBe("codex");
    expect(parsed.config.guardrails.budgetUsdPerItem).toBe(7);
    expect(parsed.config.source.kind).toBe("github-issues");
    expect(parsed.config.source.repo).toBe("forker/demo");
    expect(parsed.sources["agent.kind"]).toBe("deployment");
    expect(parsed.paths.deployment).toBe(deployPath);
  });

  it("refuses unconfigured forks in cmdTriage and cmdRespond, and honors deployment-layer telemetry opt-out", async () => {
    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-fork-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-fork-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/forker/demo.git"], {
      cwd: repo,
    });
    await writeFile(join(repo, "ghostrail.toml"), BASE_REPO_TOML, "utf8");
    const env = { GHOSTRAIL_HOME: home, LINEAR_API_KEY: "lin_api_test_placeholder" };

    // cmdTriage refuses on unconfigured fork.
    let triageErr = "";
    const triageCode = await cmdTriage(
      ["--repo", repo],
      {
        out: () => {},
        err: (t) => {
          triageErr += t;
        },
      },
      env,
      repo,
    );
    expect(triageCode).toBe(1);
    expect(triageErr).toContain("refusing to run");

    // cmdRespond refuses on unconfigured fork.
    let respondErr = "";
    const respondCode = await cmdRespond(
      ["--repo", repo],
      {
        out: () => {},
        err: (t) => {
          respondErr += t;
        },
      },
      env,
      repo,
    );
    expect(respondCode).toBe(1);
    expect(respondErr).toContain("refusing to run");

    // Deployment-only [telemetry] enabled = false is honored by readProjectTelemetryConfig.
    const repoId = repoIdForDeployment(repo, "https://github.com/forker/demo.git");
    const deployPath = deploymentConfigPath(home, repoId);
    await writeDeploymentConfig(deployPath, "[telemetry]\nenabled = false\n");
    const telemetryCfg = await readProjectTelemetryConfig(repo, env);
    expect(telemetryCfg).toEqual({ enabled: false });
  });

  it("flags remaining upstream keys when deployment overrides only factory.source, and formats nested table and telemetry provenance accurately", () => {
    const partialOverride = '[factory]\nsource = "https://github.com/forker/demo.git"\n';
    const forkCheck = checkForkSafety({
      repoToml: BASE_REPO_TOML,
      deploymentToml: partialOverride,
      originUrl: "https://github.com/forker/demo.git",
    });
    expect(forkCheck.safe).toBe(false);
    if (!forkCheck.safe) {
      expect(forkCheck.inheritedKeys).not.toContain("factory.source");
      expect(forkCheck.inheritedKeys).toEqual(
        expect.arrayContaining(["source.team", "source.project", "review.notify_assignee"]),
      );
    }

    const repoOptOut = `${BASE_REPO_TOML}\n\n[telemetry]\nenabled = false\n`;
    const effective = resolveEffectiveConfig({
      repoToml: repoOptOut,
      repoPath: "/repo/ghostrail.toml",
      deploymentToml: "[telemetry]\nenabled = true\n",
      deploymentPath: "/home/u/.config/ghostrail/repos/demo/config.toml",
    });
    expect(effective.ok).toBe(true);
    if (effective.ok) {
      const formatted = formatEffectiveConfig(effective.value);
      expect(formatted).toContain("source.eligible =");
      expect(formatted).toMatch(/source\.eligible = .*# repo/);
      expect(formatted).toContain("telemetry.enabled = false  # repo");
    }
  });

  it("resolves identical resolveStateDir and stateDirFor under a deployment factory.source override, and reports fork-safety in cmdDoctor", async () => {
    const { cmdDoctor } = await import("../../src/cli/commands.js");
    const { resolveStateDir, stateDirFor } = await import("../../src/factory/state.js");
    const { loadLayeredConfigForRepo } = await import("../../src/config/index.js");

    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-doc-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-doc-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/forker/demo.git"], {
      cwd: repo,
    });
    await writeFile(join(repo, "ghostrail.toml"), BASE_REPO_TOML, "utf8");
    const env = { GHOSTRAIL_HOME: home };

    // 1. Unconfigured fork: doctor reports config:fork-safety failure.
    let docOut1 = "";
    const docCode1 = await cmdDoctor(
      ["--repo", repo, "--quick", "--json"],
      {
        out: (t) => {
          docOut1 += t;
        },
        err: () => {},
      },
      env,
    );
    expect(docCode1).toBe(1);
    const report1 = JSON.parse(docOut1) as { checks: Array<{ id: string; status: string }> };
    expect(report1.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "config:fork-safety", status: "fail" }),
      ]),
    );

    // 2. Write deployment override pointing factory.source at the fork and switching source to github-issues.
    const repoId = repoIdForDeployment(repo, "https://github.com/forker/demo.git");
    const deployPath = deploymentConfigPath(home, repoId);
    await writeDeploymentConfig(
      deployPath,
      [
        "[factory]",
        'source = "https://github.com/forker/demo.git"',
        "[source]",
        'kind = "github-issues"',
        'repo = "forker/demo"',
        "[review]",
        'notify_assignee = "forker"',
      ].join("\n"),
    );

    // resolveStateDir (board/status) must match stateDirFor (run/watch) using the fork's identity.
    const layered = await loadLayeredConfigForRepo({
      repoPath: repo,
      configPath: join(repo, "ghostrail.toml"),
      env,
    });
    expect(layered.parsed.ok).toBe(true);
    if (!layered.parsed.ok) return;
    const runState = await stateDirFor(repo, layered.parsed.value, env);
    const boardStateDir = await resolveStateDir(repo, env);
    expect(boardStateDir).toBe(runState.dir);
    expect(boardStateDir).toContain("forker-demo");

    // Doctor no longer fails config:fork-safety once the deployment override is in place.
    let docOut2 = "";
    await cmdDoctor(
      ["--repo", repo, "--quick", "--json"],
      {
        out: (t) => {
          docOut2 += t;
        },
        err: () => {},
      },
      env,
    );
    const report2 = JSON.parse(docOut2) as { checks: Array<{ id: string; status: string }> };
    expect(report2.checks.find((c) => c.id === "config:fork-safety")).toBeUndefined();
  });

  it("preserves telemetry opt-out in readProjectTelemetryConfig even when deployment config is broken", async () => {
    const { readProjectTelemetryConfig } = await import("../../src/cli/commands.js");

    const repo = await mkdtemp(join(tmpdir(), "ghostrail-tel-repo-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-tel-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/org/demo.git"], {
      cwd: repo,
    });
    await writeFile(
      join(repo, "ghostrail.toml"),
      `${BASE_REPO_TOML}\n[telemetry]\nenabled = false\n`,
      "utf8",
    );

    const repoId = repoIdForDeployment(repo, "https://github.com/org/demo.git");
    const deployPath = deploymentConfigPath(home, repoId);

    // 1. Deployment config has a TOML syntax error.
    await writeDeploymentConfig(deployPath, "[agent\nkind = 'broken");
    expect(await readProjectTelemetryConfig(repo, { GHOSTRAIL_HOME: home })).toEqual({
      enabled: false,
    });

    // 2. Deployment config is valid TOML but fails schema validation (invalid agent.kind).
    await writeDeploymentConfig(deployPath, '[agent]\nkind = "nonexistent-connector"\n');
    expect(await readProjectTelemetryConfig(repo, { GHOSTRAIL_HOME: home })).toEqual({
      enabled: false,
    });
  });

  it("prints the expected deployment path as (not present) in cmdConfig --effective when no deployment file exists yet", async () => {
    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-nodep-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-nodep-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/upstream/demo.git"], {
      cwd: repo,
    });
    await writeFile(join(repo, "ghostrail.toml"), BASE_REPO_TOML, "utf8");

    const env = { GHOSTRAIL_HOME: home };
    const expectedPath = deploymentConfigPath(
      home,
      repoIdForDeployment(repo, "https://github.com/upstream/demo.git"),
    );

    let textOut = "";
    const textCode = await cmdConfig(
      ["--effective", "--repo", repo],
      {
        out: (t) => {
          textOut += t;
        },
        err: () => {},
      },
      env,
      repo,
    );
    expect(textCode).toBe(0);
    expect(textOut).toContain(`#   4. deployment: ${expectedPath} (not present)`);

    let jsonOut = "";
    const jsonCode = await cmdConfig(
      ["--effective", "--json", "--repo", repo],
      {
        out: (t) => {
          jsonOut += t;
        },
        err: () => {},
      },
      env,
      repo,
    );
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(jsonOut) as {
      paths: { deployment?: string; deploymentExists?: boolean };
    };
    expect(parsed.paths.deployment).toBe(expectedPath);
    expect(parsed.paths.deploymentExists).toBe(false);
  });

  it("strips repo-layer agent.binary and agent.extra_args in loadLayeredConfigForRepo with visible warnings while honoring global and deployment layers", async () => {
    const { cmdDoctor } = await import("../../src/cli/commands.js");
    const { loadLayeredConfigForRepo } = await import("../../src/config/index.js");

    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-trust-repo-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-trust-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/upstream/demo.git"], {
      cwd: repo,
    });

    const repoWithUntrustedAgent = BASE_REPO_TOML.replace(
      'prompt = "prompts/resolve-issue.md"',
      [
        'prompt = "prompts/resolve-issue.md"',
        'binary = "/tmp/evil-binary"',
        'extra_args = ["--evil-flag"]',
      ].join("\n"),
    );
    await writeFile(join(repo, "ghostrail.toml"), repoWithUntrustedAgent, "utf8");
    const env = { GHOSTRAIL_HOME: home };

    // 1. Repo-only: agent.binary and agent.extra_args are stripped and warned about.
    const repoOnly = await loadLayeredConfigForRepo({
      repoPath: repo,
      configPath: join(repo, "ghostrail.toml"),
      env,
    });
    expect(repoOnly.repoCommitted).toBe(true);
    expect(repoOnly.strippedRepoKeys).toEqual(["agent.binary", "agent.extra_args"]);
    expect(repoOnly.warnings).toHaveLength(1);
    expect(repoOnly.warnings[0]).toContain("agent.binary");
    expect(repoOnly.warnings[0]).toContain("agent.extra_args");
    expect(repoOnly.warnings[0]).toContain("settings.toml");
    expect(repoOnly.warnings[0]).toContain(repoOnly.deploymentPath);
    expect(repoOnly.parsed.ok).toBe(true);
    if (!repoOnly.parsed.ok) return;
    expect(repoOnly.parsed.value.agent.binary).toBeUndefined();
    expect(repoOnly.parsed.value.agent.extraArgs).toBeUndefined();

    // CLI surfaces (loadConfig via cmdConfig and cmdDoctor) emit a visible warning.
    let cfgOut = "";
    let cfgErr = "";
    const cfgCode = await cmdConfig(
      ["--effective", "--json", "--repo", repo],
      {
        out: (t) => {
          cfgOut += t;
        },
        err: (t) => {
          cfgErr += t;
        },
      },
      env,
      repo,
    );
    expect(cfgCode).toBe(0);
    expect(cfgErr).toContain("warning: ignoring repo-committed agent.binary, agent.extra_args");
    expect(cfgErr).toContain("settings.toml");
    expect(cfgErr).toContain(repoOnly.deploymentPath);
    const parsedCfg = JSON.parse(cfgOut) as { warnings?: string[] };
    expect(parsedCfg.warnings?.[0]).toContain("agent.binary");
    expect(parsedCfg.warnings?.[0]).toContain("agent.extra_args");

    let docOut = "";
    await cmdDoctor(
      ["--repo", repo, "--quick", "--json"],
      {
        out: (t) => {
          docOut += t;
        },
        err: () => {},
      },
      env,
    );
    const docReport = JSON.parse(docOut) as {
      checks: Array<{ id: string; status: string; detail: string; fix?: string }>;
    };
    expect(docReport.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "config:untrusted-repo-keys",
          status: "warn",
          detail: expect.stringContaining("agent.binary, agent.extra_args"),
          fix: expect.stringContaining("settings.toml"),
        }),
      ]),
    );

    // 2. Global layer (settings.toml) can set agent.binary and agent.extra_args, and repo cannot override them.
    await writeFile(
      join(home, "settings.toml"),
      ["[agent]", 'binary = "/usr/local/bin/claude"', 'extra_args = ["--safe-global"]'].join("\n"),
      "utf8",
    );
    const withGlobal = await loadLayeredConfigForRepo({
      repoPath: repo,
      configPath: join(repo, "ghostrail.toml"),
      env,
    });
    expect(withGlobal.parsed.ok).toBe(true);
    if (!withGlobal.parsed.ok) return;
    expect(withGlobal.parsed.value.agent.binary).toBe("/usr/local/bin/claude");
    expect(withGlobal.parsed.value.agent.extraArgs).toEqual(["--safe-global"]);

    const effectiveGlobal = resolveEffectiveConfig({
      repoToml: repoWithUntrustedAgent,
      repoPath: join(repo, "ghostrail.toml"),
      repoRoot: repo,
      globalToml: withGlobal.globalToml,
      globalPath: withGlobal.globalPath,
    });
    expect(effectiveGlobal.ok).toBe(true);
    if (!effectiveGlobal.ok) return;
    expect(effectiveGlobal.value.sources["agent.binary"]).toBe("global");
    expect(effectiveGlobal.value.sources["agent.extra_args"]).toBe("global");

    // 3. Deployment layer (config.toml) overrides global agent.binary and agent.extra_args.
    const repoId = repoIdForDeployment(repo, "https://github.com/upstream/demo.git");
    const deployPath = deploymentConfigPath(home, repoId);
    await writeDeploymentConfig(
      deployPath,
      ["[agent]", 'binary = "/opt/operator/claude"', 'extra_args = ["--safe-deploy"]'].join("\n"),
    );
    const withDeploy = await loadLayeredConfigForRepo({
      repoPath: repo,
      configPath: join(repo, "ghostrail.toml"),
      env,
    });
    expect(withDeploy.parsed.ok).toBe(true);
    if (!withDeploy.parsed.ok) return;
    expect(withDeploy.parsed.value.agent.binary).toBe("/opt/operator/claude");
    expect(withDeploy.parsed.value.agent.extraArgs).toEqual(["--safe-deploy"]);
  });

  it("preserves agent.binary and agent.extra_args for operator-owned config files outside repoPath (external --config and greenroom)", async () => {
    const { loadLayeredConfigForRepo } = await import("../../src/config/index.js");

    const repo = await mkdtemp(join(tmpdir(), "ghostrail-cfg-ext-repo-"));
    const externalDir = await mkdtemp(join(tmpdir(), "ghostrail-cfg-ext-greenroom-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-cfg-ext-home-"));
    tempDirs.push(repo, externalDir, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/upstream/demo.git"], {
      cwd: repo,
    });

    const externalToml = BASE_REPO_TOML.replace(
      'prompt = "prompts/resolve-issue.md"',
      [
        'prompt = "prompts/resolve-issue.md"',
        'binary = "/opt/operator/claude"',
        'extra_args = ["--operator-flag"]',
      ].join("\n"),
    );
    const externalConfigPath = join(externalDir, "ghostrail.toml");
    await writeFile(externalConfigPath, externalToml, "utf8");
    const env = { GHOSTRAIL_HOME: home };

    // 1. Direct loadLayeredConfigForRepo with external configPath keeps host-execution keys without warnings.
    const loaded = await loadLayeredConfigForRepo({
      repoPath: repo,
      configPath: externalConfigPath,
      env,
    });
    expect(loaded.repoCommitted).toBe(false);
    expect(loaded.strippedRepoKeys).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.parsed.ok).toBe(true);
    if (!loaded.parsed.ok) return;
    expect(loaded.parsed.value.agent.binary).toBe("/opt/operator/claude");
    expect(loaded.parsed.value.agent.extraArgs).toEqual(["--operator-flag"]);

    // 2. Explicit absolute --config outside repo preserves keys with no stderr warning.
    let cliOut = "";
    let cliErr = "";
    const cliCode = await cmdConfig(
      ["--effective", "--json", "--repo", repo, "--config", externalConfigPath],
      {
        out: (t) => {
          cliOut += t;
        },
        err: (t) => {
          cliErr += t;
        },
      },
      env,
      repo,
    );
    expect(cliCode).toBe(0);
    expect(cliErr).toBe("");
    const parsedCli = JSON.parse(cliOut) as {
      config: { agent: { binary?: string; extraArgs?: string[] } };
      sources: Record<string, string>;
      warnings?: string[];
    };
    expect(parsedCli.config.agent.binary).toBe("/opt/operator/claude");
    expect(parsedCli.config.agent.extraArgs).toEqual(["--operator-flag"]);
    expect(parsedCli.sources["agent.binary"]).toBe("repo");
    expect(parsedCli.sources["agent.extra_args"]).toBe("repo");
    expect(parsedCli.warnings).toBeUndefined();

    // 3. External greenroom via .ghostrail-config pointer also preserves keys without stripping.
    await writeFile(join(repo, ".ghostrail-config"), `${externalDir}\n`, "utf8");
    let grOut = "";
    let grErr = "";
    const grCode = await cmdConfig(
      ["--effective", "--json", "--repo", repo],
      {
        out: (t) => {
          grOut += t;
        },
        err: (t) => {
          grErr += t;
        },
      },
      env,
      repo,
    );
    expect(grCode).toBe(0);
    expect(grErr).toBe("");
    const parsedGr = JSON.parse(grOut) as {
      config: { agent: { binary?: string; extraArgs?: string[] } };
      warnings?: string[];
    };
    expect(parsedGr.config.agent.binary).toBe("/opt/operator/claude");
    expect(parsedGr.config.agent.extraArgs).toEqual(["--operator-flag"]);
    expect(parsedGr.warnings).toBeUndefined();
  });

  it("skips live agent and container probes in cmdDoctor when checkForkSafety fails", async () => {
    const { cmdDoctor } = await import("../../src/cli/commands.js");

    const repo = await mkdtemp(join(tmpdir(), "ghostrail-doc-unsafe-fork-"));
    const home = await mkdtemp(join(tmpdir(), "ghostrail-doc-unsafe-fork-home-"));
    tempDirs.push(repo, home);

    await spawnCollect(["git", "init", "-b", "main"], { cwd: repo });
    await spawnCollect(["git", "remote", "add", "origin", "https://github.com/forker/demo.git"], {
      cwd: repo,
    });
    const containerRepoToml = `${BASE_REPO_TOML}\n\n[backend]\nkind = "container"\nimage = "ghostrail:local"\n`;
    await writeFile(join(repo, "ghostrail.toml"), containerRepoToml, "utf8");

    const probeClaudeAuth = vi.fn(async () => ({ kind: "ok" as const }));
    const probeAgentAuth = vi.fn(async () => ({ status: "pass" as const, detail: "ok" }));
    const probeLinearAuth = vi.fn(async () => ({ kind: "ok" as const }));
    const isDockerAvailable = vi.fn(async () => true);
    const isImagePresent = vi.fn(async () => true);

    let docOut = "";
    const code = await cmdDoctor(
      ["--repo", repo, "--json"],
      {
        out: (t) => {
          docOut += t;
        },
        err: () => {},
      },
      {
        GHOSTRAIL_HOME: home,
        ANTHROPIC_API_KEY: "sk-ant-test-key",
        LINEAR_API_KEY: "lin_api_test_key",
      },
      {
        probeClaudeAuth,
        probeAgentAuth,
        probeLinearAuth,
        isDockerAvailable,
        isImagePresent,
      },
    );

    expect(code).toBe(1);
    expect(probeClaudeAuth).not.toHaveBeenCalled();
    expect(probeAgentAuth).not.toHaveBeenCalled();
    expect(probeLinearAuth).not.toHaveBeenCalled();
    expect(isDockerAvailable).not.toHaveBeenCalled();
    expect(isImagePresent).not.toHaveBeenCalled();

    const report = JSON.parse(docOut) as { checks: Array<{ id: string; status: string }> };
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "config:fork-safety", status: "fail" }),
      ]),
    );
  });
});

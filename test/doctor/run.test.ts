import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../../src/config/load.js";
import type { GhostrailConfig } from "../../src/config/schema.js";
import { runDoctor } from "../../src/doctor/run.js";

/**
 * Contract: specs/doctor-command.spec.md, "Checks performed" and "Ordering and
 * output". Nothing here reaches git, docker, `claude`, or the network — every
 * probe is a fake passed through `deps`.
 */

const MINIMAL_TOML = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "x", unassigned = true }
[agent]
kind = "claude-code"
prompt = "prompts/agent.md"
[gate]
commands = ["pnpm lint"]
`;

function parsedConfig(toml: string): { ok: true; value: GhostrailConfig } {
  const parsed = parseConfig(toml);
  if (!parsed.ok) throw new Error(`test fixture does not parse: ${JSON.stringify(parsed.errors)}`);
  return parsed;
}

function ids(checks: { id: string }[]): string[] {
  return checks.map((check) => check.id);
}

function noopDeps() {
  return {
    isCommitted: vi.fn(async () => true),
    readPackageScripts: vi.fn(async () => ({ lint: "biome check ." })),
    isDockerAvailable: vi.fn(async () => true),
    isImagePresent: vi.fn(async () => true),
    probeClaudeAuth: vi.fn(async () => ({ kind: "ok" as const })),
    probeLinearAuth: vi.fn(async () => ({ kind: "ok" as const })),
    probeVcs: vi.fn(async () => ({
      gitAvailable: true,
      hasOriginRemote: true,
      worktreeDirWritable: true,
      githubAuthAvailable: true,
    })),
    probeCiWorkflows: vi.fn(async () => [".github/workflows/ci.yml"]),
    probeRecentCheckRuns: vi.fn(async () => false),
    probePrReviewers: vi.fn(async () => []),
    probePrCommentAuthors: vi.fn(async () => []),
    probeAgentsMd: vi.fn(async () => ({
      hasAgentsMd: true,
      hasReporig: true,
      hasPrecedenceNote: true,
    })),
    buildClaudeProposal: vi.fn(async () => ({ missingPins: [] })),
  };
}

describe("runDoctor", () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(join(tmpdir(), "ghostrail-doctor-run-"));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it("runs every check, in the documented order, for a fully healthy local-worktree setup", async () => {
    const deps = noopDeps();
    await mkdir(join(repoPath, "prompts"), { recursive: true });
    await writeFile(join(repoPath, "prompts", "agent.md"), "prompt body", "utf8");
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: { ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );

    expect(ids(report.checks)).toEqual([
      "config",
      "prompt:agent.prompt",
      "gate",
      "respond:ignore-authors",
      "backend",
      "claude-profile",
      "credential:claude-auth",
      "credential:linear",
      "credential:github",
      "probe:claude-auth",
      "probe:linear-auth",
      "component:vcs",
      "component:ci",
      "component:pr-review",
      "component:agents-md",
      "history",
    ]);
    expect(report.checks.every((check) => check.status !== "fail")).toBe(true);
  });

  it("short-circuits config-dependent checks when config failed to parse, but keeps running the rest", async () => {
    const deps = noopDeps();
    const report = await runDoctor(
      {
        repoPath,
        config: { ok: false, errors: [{ path: "backend.kind", message: "must be one of ..." }] },
        env: { ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );

    expect(ids(report.checks)).toEqual([
      "config",
      "claude-profile",
      "credential:claude-auth",
      "credential:linear",
      "credential:github",
      "probe:claude-auth",
      "probe:linear-auth",
      "component:vcs",
      "component:ci",
      "component:pr-review",
      "component:agents-md",
      "history",
    ]);
    expect(report.checks[0]?.status).toBe("fail");
    expect(deps.isCommitted).not.toHaveBeenCalled();
    expect(deps.readPackageScripts).not.toHaveBeenCalled();
    // The real eligible-issues query needs the configured team/project/filter,
    // which does not exist without a parsed config (TJ-1662).
    expect(deps.probeLinearAuth).not.toHaveBeenCalled();
    const linearProbe = report.checks.find((check) => check.id === "probe:linear-auth");
    expect(linearProbe?.status).toBe("warn");
    expect(linearProbe?.detail).toContain("ghostrail.toml failed to parse");
  });

  it("only checks a prompt path actually configured (respond/triage are optional)", async () => {
    const deps = noopDeps();
    const toml = `${MINIMAL_TOML}\n[respond]\nprompt = "prompts/respond.md"\n`;
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(ids(report.checks)).toContain("prompt:agent.prompt");
    expect(ids(report.checks)).toContain("prompt:respond.prompt");
    expect(ids(report.checks)).not.toContain("prompt:triage.prompt");
  });

  it("checks whether a prompt is committed only once it exists on disk", async () => {
    const isCommitted = vi.fn(async () => true);
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      { ...noopDeps(), isCommitted },
    );
    // The prompt file itself does not exist on disk in this fixture, so a missing
    // file is reported directly and isCommitted is never reached.
    expect(isCommitted).not.toHaveBeenCalled();
  });

  it("resolves an existing prompt against the repo root and asks git whether it is committed", async () => {
    await mkdir(join(repoPath, "prompts"), { recursive: true });
    await writeFile(join(repoPath, "prompts", "agent.md"), "prompt body", "utf8");
    const isCommitted = vi.fn(async () => true);
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      { ...noopDeps(), isCommitted },
    );
    expect(isCommitted).toHaveBeenCalledWith(repoPath, "prompts/agent.md");
  });

  it("does not run the claude probe when no claude credential is usable", async () => {
    const deps = noopDeps();
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeClaudeAuth).not.toHaveBeenCalled();
  });

  it("does not run the linear probe when LINEAR_API_KEY is unusable", async () => {
    const deps = noopDeps();
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: { LINEAR_API_KEY: "   " },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeLinearAuth).not.toHaveBeenCalled();
  });

  it("skips both probes under --quick even when credentials are usable, and never calls docker/image checks", async () => {
    const deps = noopDeps();
    const toml = `${MINIMAL_TOML}\n[backend]\nkind = "container"\nimage = "ghostrail-factory:local"\n`;
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: { ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeClaudeAuth).not.toHaveBeenCalled();
    expect(deps.probeLinearAuth).not.toHaveBeenCalled();
    expect(deps.isDockerAvailable).not.toHaveBeenCalled();
    expect(deps.isImagePresent).not.toHaveBeenCalled();
  });

  it("passes the configured backend kind and image to the claude probe", async () => {
    const deps = noopDeps();
    const toml = `${MINIMAL_TOML}\n[backend]\nkind = "container"\nimage = "ghostrail-factory:local"\n`;
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: { ANTHROPIC_API_KEY: "sk-real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeClaudeAuth).toHaveBeenCalledWith(
      expect.objectContaining({ backendKind: "container", image: "ghostrail-factory:local" }),
    );
  });

  it("passes the configured team/project/filter to the linear probe, not a stand-in", async () => {
    const deps = noopDeps();
    const toml = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
project = "Factory"
eligible = { state = "Todo", label = "x" }
[agent]
kind = "claude-code"
prompt = "prompts/agent.md"
[gate]
commands = ["pnpm lint"]
`;
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: { LINEAR_API_KEY: "lin_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeLinearAuth).toHaveBeenCalledWith({
      apiKey: "lin_real",
      team: "TJ",
      project: "Factory",
      eligible: { state: "Todo", labels: ["x"] },
    });
  });

  it("checks image presence only when docker is available and a custom image is configured", async () => {
    const deps = noopDeps();
    const toml = `${MINIMAL_TOML}\n[backend]\nkind = "container"\nimage = "ghostrail-factory:local"\n`;
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: {},
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.isDockerAvailable).toHaveBeenCalledTimes(1);
    expect(deps.isImagePresent).toHaveBeenCalledWith("ghostrail-factory:local");
  });

  it("does not check image presence when no custom image is configured", async () => {
    const deps = noopDeps();
    const toml = `${MINIMAL_TOML}\n[backend]\nkind = "container"\n`;
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: {},
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.isImagePresent).not.toHaveBeenCalled();
  });

  it("does not build a claude-profile proposal when no profile is in use", async () => {
    const deps = noopDeps();
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.buildClaudeProposal).not.toHaveBeenCalled();
    const claudeProfile = report.checks.find((check) => check.id === "claude-profile");
    expect(claudeProfile?.status).toBe("pass");
  });

  it("builds a claude-profile proposal with claude-setup's own default pins when a profile is in use", async () => {
    const deps = noopDeps();
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: true,
        claudeProfileDir: "/config/ghostrail/claude",
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.buildClaudeProposal).toHaveBeenCalledWith("/home/op", "/config/ghostrail/claude", [
      "testbotpro",
    ]);
  });

  it("passes historyRows straight through to the history check", async () => {
    const deps = noopDeps();
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [
          { schemaVersion: 1, runId: "r1", state: "done", gate: [], artifacts: [], events: 1 },
        ],
      },
      deps,
    );
    const history = report.checks.find((check) => check.id === "history");
    expect(history?.detail).toContain("done");
  });

  it("forwards claudeProfileDir into probeClaudeAuth", async () => {
    const deps = noopDeps();
    await runDoctor(
      {
        repoPath,
        config: parsedConfig(MINIMAL_TOML),
        env: { ANTHROPIC_API_KEY: "sk-real" },
        quick: false,
        claudeProfileDir: "/config/ghostrail/claude",
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(deps.probeClaudeAuth).toHaveBeenCalledWith(
      expect.objectContaining({ claudeProfileDir: "/config/ghostrail/claude" }),
    );
  });

  it("checks release.prompt when [release] is configured", async () => {
    const deps = noopDeps();
    await mkdir(join(repoPath, "prompts"), { recursive: true });
    await writeFile(join(repoPath, "prompts", "agent.md"), "agent", "utf8");
    await writeFile(join(repoPath, "prompts", "release.md"), "release", "utf8");
    const toml = `${MINIMAL_TOML}\n[release]\nprompt = "prompts/release.md"\n`;
    const report = await runDoctor(
      {
        repoPath,
        config: parsedConfig(toml),
        env: {},
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    const releaseCheck = report.checks.find((c) => c.id === "prompt:release.prompt");
    expect(releaseCheck?.status).toBe("pass");
    expect(deps.isCommitted).toHaveBeenCalledWith(repoPath, "prompts/release.md");
  });

  it("resolves prompts from promptSourceDir and skips isCommitted for greenroom prompts", async () => {
    const greenroomDir = await mkdtemp(join(tmpdir(), "ghostrail-doctor-greenroom-"));
    try {
      await mkdir(join(greenroomDir, "prompts"), { recursive: true });
      await writeFile(join(greenroomDir, "prompts", "agent.md"), "external prompt", "utf8");
      const deps = noopDeps();
      const report = await runDoctor(
        {
          repoPath,
          promptSourceDir: greenroomDir,
          config: parsedConfig(MINIMAL_TOML),
          env: {},
          quick: true,
          claudeSourceHome: "/home/op",
          historyRows: [],
        },
        deps,
      );
      const promptCheck = report.checks.find((c) => c.id === "prompt:agent.prompt");
      expect(promptCheck?.status).toBe("pass");
      expect(deps.isCommitted).not.toHaveBeenCalled();
    } finally {
      await rm(greenroomDir, { recursive: true, force: true });
    }
  });

  it("probes PR comment authors on Linear repos with repoSlug even when ignored is non-empty", async () => {
    const probePrCommentAuthors = vi.fn(async () => ["vercel[bot]"]);
    const report = await runDoctor(
      {
        repoPath,
        repoSlug: "acme/widgets",
        config: parsedConfig(MINIMAL_TOML),
        env: { GH_TOKEN: "ghp_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      { ...noopDeps(), probePrCommentAuthors },
    );
    expect(probePrCommentAuthors).toHaveBeenCalledWith({
      repoPath,
      label: "ghostrail",
      ignored: ["linear"],
      repoSlug: "acme/widgets",
    });
    const respondCheck = report.checks.find((c) => c.id === "respond:ignore-authors");
    expect(respondCheck?.status).toBe("warn");
    expect(respondCheck?.detail).toContain("vercel[bot]");
  });

  it("passes respond:ignore-authors on Linear repos when open PRs only have human reviewers", async () => {
    const probePrCommentAuthors = vi.fn(async () => ["alice", "bob"]);
    const report = await runDoctor(
      {
        repoPath,
        repoSlug: "acme/widgets",
        config: parsedConfig(MINIMAL_TOML),
        env: { GH_TOKEN: "ghp_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      { ...noopDeps(), probePrCommentAuthors },
    );
    expect(probePrCommentAuthors).toHaveBeenCalledTimes(1);
    const respondCheck = report.checks.find((c) => c.id === "respond:ignore-authors");
    expect(respondCheck?.status).toBe("pass");
    expect(respondCheck?.detail).toContain("linear");
  });

  it("includes [review].reviewers in ignored authors so configured reviewers do not trigger warnings", async () => {
    const probePrCommentAuthors = vi.fn(async ({ ignored }: { ignored: readonly string[] }) =>
      ["roborev", "vercel[bot]"].filter((author) => !ignored.includes(author)),
    );
    const toml = `${MINIMAL_TOML}\n[review]\nreviewers = ["roborev"]\n`;
    const report = await runDoctor(
      {
        repoPath,
        repoSlug: "acme/widgets",
        config: parsedConfig(toml),
        env: { GH_TOKEN: "ghp_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      { ...noopDeps(), probePrCommentAuthors },
    );
    expect(probePrCommentAuthors).toHaveBeenCalledWith(
      expect.objectContaining({
        ignored: expect.arrayContaining(["linear", "roborev"]),
      }),
    );
    const respondCheck = report.checks.find((c) => c.id === "respond:ignore-authors");
    expect(respondCheck?.status).toBe("warn");
    expect(respondCheck?.detail).toContain("vercel[bot]");
    expect(respondCheck?.detail).not.toContain("roborev");
  });

  it("omits Linear checks, requires GitHub credential, and runs probe:github-auth for github-issues", async () => {
    const githubToml = `
[factory]
name = "gh-factory"

[source]
kind = "github-issues"
repo = "acme/widgets"
eligible = { state = "open", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/agent.md"

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm lint"]
`;
    const probeGitHubAuth = vi.fn(async () => ({ kind: "ok" as const }));
    const deps = {
      ...noopDeps(),
      probeGitHubAuth,
      probePrCommentAuthors: vi.fn(async () => []),
    };
    await mkdir(join(repoPath, "prompts"), { recursive: true });
    await writeFile(join(repoPath, "prompts", "agent.md"), "prompt body", "utf8");

    const passing = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real", GH_TOKEN: "ghp_real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );

    expect(ids(passing.checks)).toEqual([
      "config",
      "prompt:agent.prompt",
      "gate",
      "respond:ignore-authors",
      "backend",
      "claude-profile",
      "credential:claude-auth",
      "credential:github",
      "probe:claude-auth",
      "probe:github-auth",
      "component:vcs",
      "component:ci",
      "component:pr-review",
      "component:agents-md",
      "history",
    ]);
    expect(passing.checks.every((check) => check.status !== "fail")).toBe(true);
    expect(deps.probeLinearAuth).not.toHaveBeenCalled();
    expect(probeGitHubAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath,
        repoSlug: "acme/widgets",
        eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
      }),
    );

    // Host `gh auth login` (no GH_TOKEN, githubAuthAvailable: true) passes credential:github
    // and runs both probe:github-auth and probePrCommentAuthors on local-worktree.
    probeGitHubAuth.mockClear();
    deps.probePrCommentAuthors.mockClear();
    const hostGhLogin = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    const hostGhCred = hostGhLogin.checks.find((c) => c.id === "credential:github");
    const hostGhProbe = hostGhLogin.checks.find((c) => c.id === "probe:github-auth");
    expect(hostGhCred?.status).toBe("pass");
    expect(hostGhCred?.detail).toContain("host `gh` login");
    expect(hostGhProbe?.status).toBe("pass");
    expect(probeGitHubAuth).toHaveBeenCalledTimes(1);
    expect(deps.probePrCommentAuthors).toHaveBeenCalledTimes(1);

    // Neither GH_TOKEN nor host `gh` login fails credential:github and marks probe:github-auth as not-run
    probeGitHubAuth.mockClear();
    const unauthDeps = {
      ...deps,
      probeVcs: vi.fn(async () => ({
        gitAvailable: true,
        hasOriginRemote: true,
        worktreeDirWritable: true,
        githubAuthAvailable: false,
      })),
    };
    const missingToken = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real" },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      unauthDeps,
    );
    const ghCred = missingToken.checks.find((c) => c.id === "credential:github");
    const ghProbe = missingToken.checks.find((c) => c.id === "probe:github-auth");
    expect(ghCred?.status).toBe("fail");
    expect(ghProbe?.status).toBe("warn");
    expect(ghProbe?.detail).toContain("not run");
    expect(probeGitHubAuth).not.toHaveBeenCalled();

    // Blank GH_TOKEN fails credential:github and blocks probe:github-auth even if hostGhAuth is true
    const blankToken = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real", GH_TOKEN: "   " },
        quick: false,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    expect(blankToken.checks.find((c) => c.id === "credential:github")?.status).toBe("fail");
    expect(blankToken.checks.find((c) => c.id === "probe:github-auth")?.detail).toContain(
      "not run",
    );
    expect(probeGitHubAuth).not.toHaveBeenCalled();

    // --quick skips probe:github-auth with warn (both with and without GH_TOKEN)
    const quickReport = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real", GH_TOKEN: "ghp_real" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      deps,
    );
    const quickProbe = quickReport.checks.find((c) => c.id === "probe:github-auth");
    expect(quickProbe?.status).toBe("warn");
    expect(quickProbe?.detail).toContain("--quick");
    expect(probeGitHubAuth).not.toHaveBeenCalled();

    const quickNoToken = await runDoctor(
      {
        repoPath,
        config: parsedConfig(githubToml),
        env: { ANTHROPIC_API_KEY: "sk-real" },
        quick: true,
        claudeSourceHome: "/home/op",
        historyRows: [],
      },
      unauthDeps,
    );
    expect(quickNoToken.checks.find((c) => c.id === "credential:github")?.status).toBe("warn");
    expect(quickNoToken.checks.find((c) => c.id === "probe:github-auth")?.detail).toContain(
      "--quick",
    );
    expect(probeGitHubAuth).not.toHaveBeenCalled();
  });
});

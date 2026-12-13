import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cmdDoctor } from "../../src/cli/commands.js";

/**
 * Contract: specs/doctor-command.spec.md. Nothing here reaches a real
 * container, `claude`, or the network — the claude/linear probes and the
 * docker checks are always fakes injected through `deps`; only git and the
 * filesystem (both local to the temp repo this suite creates) are real.
 */

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    all: () => out.join("") + err.join(""),
  };
}

function git(repo: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: repo });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr?.toString()}`);
  }
}

/** A committed repo with a passing local-worktree config, ready for doctor to check. */
async function healthyRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "ghostrail-doctor-cli-"));
  git(repo, "init", "--quiet");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");

  await mkdir(join(repo, "prompts"), { recursive: true });
  await writeFile(join(repo, "prompts", "agent.md"), "do the thing", "utf8");
  await writeFile(
    join(repo, "ghostrail.toml"),
    `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "x", unassigned = true }
[agent]
kind = "claude-code"
prompt = "prompts/agent.md"
[backend]
kind = "local-worktree"
[gate]
commands = ["pnpm lint"]
`,
    "utf8",
  );
  await writeFile(
    join(repo, "package.json"),
    JSON.stringify({ name: "f", scripts: { lint: "biome check ." } }),
    "utf8",
  );
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "init");
  git(repo, "remote", "add", "origin", "https://github.com/example/repo.git");
  return repo;
}

function okDeps() {
  return {
    probeClaudeAuth: vi.fn(async () => ({ kind: "ok" as const })),
    probeLinearAuth: vi.fn(async () => ({ kind: "ok" as const })),
    probeVcs: vi.fn(async () => ({
      gitAvailable: true,
      hasOriginRemote: true,
      worktreeDirWritable: true,
      githubAuthAvailable: true,
    })),
    isDockerAvailable: vi.fn(async () => true),
    isImagePresent: vi.fn(async () => true),
    probePrCommentAuthors: vi.fn(async () => []),
    buildClaudeProposal: vi.fn(async () => ({ missingPins: [] })),
  };
}

describe("cmdDoctor", () => {
  let repo: string;
  let home: string;

  beforeEach(async () => {
    repo = await healthyRepo();
    home = join(repo, "..", "ghostrail-home-does-not-exist");
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("exits 0 and reports every check passing or warning for a fully healthy setup", async () => {
    const c = capture();
    const code = await cmdDoctor(
      ["--repo", repo, "--json"],
      c.streams,
      { GHOSTRAIL_HOME: home, ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
      okDeps(),
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(c.out.join("")) as { checks: { status: string }[] };
    expect(parsed.checks.some((check) => check.status === "pass")).toBe(true);
    expect(parsed.checks.every((check) => check.status !== "fail")).toBe(true);
  });

  it("exits non-zero and names the missing file when ghostrail.toml cannot be read", async () => {
    const emptyRepo = await mktempEmpty();
    const c = capture();
    const code = await cmdDoctor(
      ["--repo", emptyRepo],
      c.streams,
      { GHOSTRAIL_HOME: home },
      okDeps(),
    );
    expect(code).toBe(1);
    expect(c.all()).toContain("cannot read config file");
    await rm(emptyRepo, { recursive: true, force: true });
  });

  it("never prints a credential's value, even for a rejected key", async () => {
    const c = capture();
    const seeded = "sk-ghostrail-leak-canary-4a7f2b9c";
    await cmdDoctor(
      ["--repo", repo],
      c.streams,
      { GHOSTRAIL_HOME: home, ANTHROPIC_API_KEY: seeded, LINEAR_API_KEY: "lin_real" },
      okDeps(),
    );
    expect(c.all()).not.toContain(seeded);
  });

  it("--quick skips the claude/linear probes and the docker/image checks", async () => {
    const c = capture();
    const deps = okDeps();
    const code = await cmdDoctor(
      ["--repo", repo, "--quick"],
      c.streams,
      { GHOSTRAIL_HOME: home, ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
      deps,
    );
    expect(deps.probeClaudeAuth).not.toHaveBeenCalled();
    expect(deps.probeLinearAuth).not.toHaveBeenCalled();
    expect(c.all()).toContain("--quick");
    // A quick run's skipped probes are warnings, not failures, so it still passes.
    expect(code).toBe(0);
  });

  it("--json emits parseable JSON with ok/checks/fixes", async () => {
    const c = capture();
    const code = await cmdDoctor(
      ["--repo", repo, "--json"],
      c.streams,
      { GHOSTRAIL_HOME: home, ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "lin_real" },
      okDeps(),
    );
    const parsed = JSON.parse(c.out.join("")) as {
      ok: boolean;
      checks: unknown[];
      fixes: string[];
    };
    expect(code).toBe(0);
    expect(parsed.ok).toBe(true);
    expect(Array.isArray(parsed.checks)).toBe(true);
    expect(Array.isArray(parsed.fixes)).toBe(true);
  });

  it("exits non-zero when a credential is missing", async () => {
    const c = capture();
    const code = await cmdDoctor(
      ["--repo", repo, "--quick"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      okDeps(),
    );
    expect(code).toBe(1);
    expect(c.all()).toContain("fail");
  });

  it("supports greenroom .ghostrail-config repos without failing prompt commit checks", async () => {
    const targetRepo = await mktempEmpty();
    const greenroomDir = await mktempEmpty();
    try {
      git(targetRepo, "init", "--quiet");
      git(targetRepo, "config", "user.email", "test@example.com");
      git(targetRepo, "config", "user.name", "Test");
      git(targetRepo, "remote", "add", "origin", "https://github.com/example/greenroom.git");
      await writeFile(join(targetRepo, ".ghostrail-config"), `${greenroomDir}\n`, "utf8");
      await writeFile(
        join(targetRepo, "package.json"),
        JSON.stringify({ name: "g", scripts: { lint: "biome check ." } }),
        "utf8",
      );

      await mkdir(join(greenroomDir, "prompts"), { recursive: true });
      await writeFile(join(greenroomDir, "prompts", "agent.md"), "greenroom prompt", "utf8");
      await writeFile(
        join(greenroomDir, "ghostrail.toml"),
        `
[factory]
name = "greenroom"
[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "x", unassigned = true }
[agent]
kind = "claude-code"
prompt = "prompts/agent.md"
[backend]
kind = "local-worktree"
[gate]
commands = ["pnpm lint"]
`,
        "utf8",
      );

      const c = capture();
      const probePrCommentAuthors = vi.fn(async () => []);
      const code = await cmdDoctor(
        ["--repo", targetRepo, "--json"],
        c.streams,
        {
          GHOSTRAIL_HOME: home,
          ANTHROPIC_API_KEY: "sk-real",
          LINEAR_API_KEY: "lin_real",
          GH_TOKEN: "ghp_real",
        },
        { ...okDeps(), probePrCommentAuthors },
      );

      expect(code).toBe(0);
      const parsed = JSON.parse(c.out.join("")) as {
        ok: boolean;
        checks: { id: string; status: string; detail: string }[];
      };
      expect(parsed.ok).toBe(true);
      const promptCheck = parsed.checks.find((check) => check.id === "prompt:agent.prompt");
      expect(promptCheck?.status).toBe("pass");
      expect(probePrCommentAuthors).toHaveBeenCalledWith(
        expect.objectContaining({ repoSlug: "example/greenroom" }),
      );
    } finally {
      await rm(targetRepo, { recursive: true, force: true });
      await rm(greenroomDir, { recursive: true, force: true });
    }
  });
});

async function mktempEmpty(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ghostrail-doctor-empty-"));
}

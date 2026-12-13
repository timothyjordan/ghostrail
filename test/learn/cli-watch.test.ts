import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import { run as runCli } from "../../src/cli.js";
import { parseConfig } from "../../src/config/load.js";
import { runDoctor } from "../../src/doctor/run.js";
import { PASS_ORDER, duePasses } from "../../src/loop/schedule.js";
import { ALLOWED_CHECK_IDS, sanitizeCommand } from "../../src/telemetry/schema.js";

const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("Task 7: watch schedule, CLI, doctor, and telemetry wiring for learn", () => {
  it("includes learn in PASS_ORDER and schedules it in duePasses", () => {
    expect(PASS_ORDER).toEqual(["fix", "respond", "triage", "learn", "release"]);

    expect(
      duePasses({
        now: 1000,
        intervals: { learn: 60_000 },
        lastRunAt: {},
      }),
    ).toEqual(["fix", "learn"]);

    expect(
      duePasses({
        now: 30_000,
        intervals: { learn: 60_000 },
        lastRunAt: { learn: 1_000 },
      }),
    ).toEqual(["fix"]);

    expect(
      duePasses({
        now: 61_000,
        intervals: { learn: 60_000 },
        lastRunAt: { learn: 1_000 },
      }),
    ).toEqual(["fix", "learn"]);

    expect(
      duePasses({
        now: 61_000,
        intervals: {},
        lastRunAt: {},
      }),
    ).toEqual(["fix"]);
  });

  it("allows 'learn' in telemetry commands and 'prompt:learn.prompt' in doctor check IDs", () => {
    expect(sanitizeCommand("learn")).toBe("learn");
    expect(ALLOWED_CHECK_IDS).toContain("prompt:learn.prompt");
  });

  it("prints help for ghostrail learn --help and exits 0", async () => {
    let out = "";
    let err = "";
    const code = await runCli(["learn", "--help"], {
      out: (t) => {
        out += t;
      },
      err: (t) => {
        err += t;
      },
    });
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("ghostrail learn");
    expect(out).toContain("--dry-run");
    expect(out).toContain("--once");
  });

  it("exits 1 with a clear message when [learn] is missing from ghostrail.toml", async () => {
    const repo = await makeTempDir("ghostrail-learn-cli-nolearn-");
    const home = await makeTempDir("ghostrail-learn-home-");
    await git(repo, ["init", "-b", "main"]);
    await writeFile(
      join(repo, "ghostrail.toml"),
      [
        "[factory]",
        'name = "demo"',
        'base_branch = "main"',
        "[source]",
        'kind = "github-issues"',
        "eligible = {}",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/resolve.md"',
      ].join("\n"),
      "utf8",
    );

    let out = "";
    let err = "";
    const code = await runCli(
      ["learn", "-C", repo],
      {
        out: (t) => {
          out += t;
        },
        err: (t) => {
          err += t;
        },
      },
      { env: { GHOSTRAIL_HOME: home, GHOSTRAIL_TELEMETRY: "0" }, cwd: repo },
    );

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("no [learn] section in the config; add one to use `ghostrail learn`");
  });

  it("runs ghostrail learn --dry-run end-to-end without invoking an agent", async () => {
    const repo = await makeTempDir("ghostrail-learn-cli-dry-");
    const home = await makeTempDir("ghostrail-learn-home-");
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.email", "test@example.com"]);
    await git(repo, ["config", "user.name", "Test User"]);

    const writeAndCommit = async (
      files: Record<string, string>,
      subject: string,
      body?: string,
    ) => {
      for (const [rel, content] of Object.entries(files)) {
        const abs = join(repo, rel);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content, "utf8");
        await git(repo, ["add", "--", rel]);
      }
      const args = ["commit", "-m", subject];
      if (body !== undefined) args.push("-m", body);
      await git(repo, args);
    };

    await writeAndCommit(
      {
        "ghostrail.toml": [
          "[factory]",
          'name = "research"',
          'base_branch = "main"',
          "[source]",
          'kind = "github-issues"',
          "eligible = {}",
          "[agent]",
          'kind = "claude-code"',
          'prompt = "prompts/research.md"',
          "[backend]",
          'kind = "local-worktree"',
          "managed_checkout = false",
          "[learn]",
          'prompt = "prompts/learn.md"',
          'targets = ["reference/rules.md"]',
          'include_paths = ["reports/**"]',
        ].join("\n"),
        "prompts/research.md": "Write report\n",
        "prompts/learn.md": "Learn from edits\n",
        "reference/rules.md": "# Rules\n",
      },
      "chore: init",
    );
    await writeAndCommit(
      { "reports/TJ-123-demo.md": "AI line\n" },
      "Draft: TJ-123",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-123",
    );
    await writeAndCommit({ "reports/TJ-123-demo.md": "Human line\n" }, "Human edit");

    let out = "";
    let err = "";
    const code = await runCli(
      ["learn", "--dry-run", "-C", repo],
      {
        out: (t) => {
          out += t;
        },
        err: (t) => {
          err += t;
        },
      },
      { env: { GHOSTRAIL_HOME: home, GHOSTRAIL_TELEMETRY: "0" }, cwd: repo },
    );

    expect(code).toBe(0);
    const jsonStart = out.indexOf("{");
    expect(jsonStart).toBeGreaterThanOrEqual(0);
    const parsed = JSON.parse(out.slice(jsonStart)) as {
      dryRun: boolean;
      items: Array<{ identifier: string; state: string; summary?: string }>;
    };
    expect(parsed.dryRun).toBe(true);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.identifier).toBe("TJ-123");
    expect(parsed.items[0]?.state).toBe("skipped");
    expect(parsed.items[0]?.summary).toContain("dry-run");
    expect(err).not.toContain("error");
  });

  it("doctor checks [learn].prompt when [learn] is configured", async () => {
    const repo = await makeTempDir("ghostrail-learn-doctor-");
    const parsed = parseConfig(
      [
        "[factory]",
        'name = "research"',
        'base_branch = "main"',
        "[source]",
        'kind = "github-issues"',
        "eligible = {}",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/research.md"',
        "[learn]",
        'prompt = "prompts/learn.md"',
        'targets = ["reference/rules.md"]',
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const report = await runDoctor(
      {
        repoPath: repo,
        config: parsed,
        env: {},
        quick: true,
        claudeSourceHome: repo,
        historyRows: [],
      },
      {
        isCommitted: async () => false,
        readPackageScripts: async () => undefined,
        probeVcs: async () => ({
          gitAvailable: true,
          hasOriginRemote: true,
          worktreeDirWritable: true,
          githubAuthAvailable: false,
        }),
        probeCiWorkflows: async () => [],
        probeAgentsMd: async () => ({
          hasAgentsMd: false,
          hasReporig: false,
          hasPrecedenceNote: false,
        }),
      },
    );

    const learnPromptCheck = report.checks.find((c) => c.id === "prompt:learn.prompt");
    expect(learnPromptCheck).toBeDefined();
    expect(learnPromptCheck?.status).toBe("fail");
  });
});

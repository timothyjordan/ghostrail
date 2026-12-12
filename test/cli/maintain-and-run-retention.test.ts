import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type MaintainReport, cmdMaintain, pruneStoreAfterRun } from "../../src/cli/commands.js";
import { renderCommandHelp, renderHelp } from "../../src/commands/help.js";
import { formatEffectiveConfig, resolveEffectiveConfig } from "../../src/config/index.js";
import { parseConfig } from "../../src/config/index.js";
import { stateDirFor } from "../../src/factory/state.js";
import { FileStore } from "../../src/store/file-store.js";

const CONFIG_TOML = `
[factory]
name = "content"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "prompts/run.md"

[backend]
kind = "local-worktree"
managed_checkout = false

[retention]
enabled = true
runs = "7d"
events = "7d"
artifacts = "7d"
`;

function makeStreams() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    streams: {
      out: (s: string) => stdout.push(s),
      err: (s: string) => stderr.push(s),
    },
    outText: () => stdout.join(""),
    errText: () => stderr.join(""),
  };
}

describe("ghostrail maintain and opportunistic run retention", () => {
  it("lists maintain in ghostrail help and renders topic help", () => {
    expect(renderHelp()).toContain("maintain");
    const topic = renderCommandHelp("maintain");
    expect(topic).toBeDefined();
    expect(topic).toContain("--dry-run");
    expect(topic).toContain("--json");
  });

  it("previews merged branches and store retention with --dry-run without deleting, then prunes on real run under lock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ghostrail-maintain-"));
    const home = join(dir, "home");
    const repo = join(dir, "repo");
    try {
      await writeFile(join(dir, "ghostrail.toml"), CONFIG_TOML, "utf8");
      const env = { GHOSTRAIL_HOME: home };
      const parsed = parseConfig(CONFIG_TOML);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const state = await stateDirFor(repo, parsed.value, env);
      const store = new FileStore(state.dir);

      const now = Date.UTC(2026, 5, 20, 0, 0, 0);
      const oldTs = now - 14 * 24 * 60 * 60 * 1000; // 14d ago (> 7d retention)
      const freshTs = now - 1 * 24 * 60 * 60 * 1000; // 1d ago

      await store.append({
        type: "claimed",
        runId: "old-run",
        ts: oldTs,
        itemId: "TJ-1",
        title: "Old",
      });
      await store.append({ type: "outcome", runId: "old-run", ts: oldTs + 1000, state: "done" });
      await store.append({
        type: "claimed",
        runId: "new-run",
        ts: freshTs,
        itemId: "TJ-2",
        title: "New",
      });
      await store.append({ type: "outcome", runId: "new-run", ts: freshTs + 1000, state: "done" });

      const oldBlobHash = await store.putArtifact(Buffer.from("old-artifact-payload"));
      const artifactFile = join(state.dir, "artifacts", oldBlobHash);
      const oldSec = Math.floor(oldTs / 1000);
      await utimes(artifactFile, oldSec, oldSec);

      const deletedBranches: string[] = [];
      const fakeGit = async (args: readonly string[]) => {
        if (args.includes("for-each-ref")) {
          return { exitCode: 0, stdout: "ghostrail/tj-1-old\tabc123\n", stderr: "" };
        }
        if (args.includes("worktree") && args.includes("list")) {
          return {
            exitCode: 0,
            stdout: `worktree ${repo}\nbranch refs/heads/main\n\n`,
            stderr: "",
          };
        }
        if (args.includes("branch") && args.includes("-D")) {
          deletedBranches.push(args.at(-1) ?? "");
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      };
      const fakeHost = {
        listAllPrs: async () => [
          {
            number: 1,
            state: "merged" as const,
            headBranch: "ghostrail/tj-1-old",
            headSha: "abc123",
            mergedAt: new Date(oldTs).toISOString(),
          },
        ],
        listPrsByBranch: async () => [],
      };

      // 1. Dry-run: previews without deleting anything
      const dry = makeStreams();
      const dryCode = await cmdMaintain(
        ["--config", join(dir, "ghostrail.toml"), "--repo", repo, "--dry-run", "--json"],
        dry.streams,
        env,
        dir,
        { git: fakeGit, host: fakeHost, now },
      );
      expect(dryCode).toBe(0);
      const dryReport = JSON.parse(dry.outText()) as MaintainReport;
      expect(dryReport.lockAcquired).toBe(true);
      expect(dryReport.dryRun).toBe(true);
      expect(dryReport.branches.wouldDelete).toHaveLength(1);
      expect(dryReport.branches.deleted).toHaveLength(0);
      expect(dryReport.retention.runsPruned).toBe(1);
      expect(dryReport.retention.eventsPruned).toBe(2);
      expect(dryReport.retention.artifactsPruned).toBe(1);
      expect(deletedBranches).toEqual([]);
      expect((await store.listRuns()).map((r) => r.runId).sort()).toEqual(["new-run", "old-run"]);

      // 2. Real run: deletes branch AND prunes old store entries
      const real = makeStreams();
      const realCode = await cmdMaintain(
        ["--config", join(dir, "ghostrail.toml"), "--repo", repo, "--json"],
        real.streams,
        env,
        dir,
        { git: fakeGit, host: fakeHost, now },
      );
      expect(realCode).toBe(0);
      const realReport = JSON.parse(real.outText()) as MaintainReport;
      expect(realReport.lockAcquired).toBe(true);
      expect(realReport.branches.deleted).toHaveLength(1);
      expect(deletedBranches).toEqual(["ghostrail/tj-1-old"]);
      expect(realReport.retention.runsPruned).toBe(1);
      expect(realReport.retention.eventsPruned).toBe(2);
      expect(realReport.retention.artifactsPruned).toBe(1);
      expect((await store.listRuns()).map((r) => r.runId)).toEqual(["new-run"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skips cleanly when another tick holds the global lock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ghostrail-maintain-lock-"));
    try {
      await writeFile(join(dir, "ghostrail.toml"), CONFIG_TOML, "utf8");
      const out = makeStreams();
      const busyLock = { acquire: vi.fn(async () => false), release: vi.fn(async () => {}) };
      const code = await cmdMaintain(
        ["--config", join(dir, "ghostrail.toml"), "--repo", dir, "--json"],
        out.streams,
        { GHOSTRAIL_HOME: join(dir, "home") },
        dir,
        { lock: busyLock },
      );
      expect(code).toBe(0);
      const report = JSON.parse(out.outText()) as MaintainReport;
      expect(report.lockAcquired).toBe(false);
      expect(busyLock.release).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("pruneStoreAfterRun runs opportunistically, respects throttle and [retention].enabled = false", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "ghostrail-run-retention-"));
    try {
      const store = new FileStore(stateDir);
      const t0 = Date.UTC(2026, 5, 20, 0, 0, 0);
      const oldTs = t0 - 10 * 24 * 60 * 60 * 1000;
      await store.append({
        type: "claimed",
        runId: "r-old",
        ts: oldTs,
        itemId: "TJ-1",
        title: "Old",
      });
      await store.append({ type: "outcome", runId: "r-old", ts: oldTs + 1000, state: "done" });

      const logger = { info: () => {}, warn: () => {} };

      // Disabled -> skipped
      const disabledRan = await pruneStoreAfterRun(
        { stateDir, logger, config: { retention: { enabled: false } } },
        { now: t0, throttleMs: 60_000 },
      );
      expect(disabledRan).toBe(false);
      expect(await store.listRuns()).toHaveLength(1);

      // Enabled, first run -> prunes
      const firstRan = await pruneStoreAfterRun(
        {
          stateDir,
          logger,
          config: { retention: { enabled: true, retainRunsMs: 7 * 86_400_000 } },
        },
        { now: t0, throttleMs: 60_000 },
      );
      expect(firstRan).toBe(true);
      expect(await store.listRuns()).toHaveLength(0);

      // Within throttle window -> skipped
      const throttledRan = await pruneStoreAfterRun(
        {
          stateDir,
          logger,
          config: { retention: { enabled: true, retainRunsMs: 7 * 86_400_000 } },
        },
        { now: t0 + 30_000, throttleMs: 60_000 },
      );
      expect(throttledRan).toBe(false);

      // After throttle window -> runs again
      const laterRan = await pruneStoreAfterRun(
        {
          stateDir,
          logger,
          config: { retention: { enabled: true, retainRunsMs: 7 * 86_400_000 } },
        },
        { now: t0 + 61_000, throttleMs: 60_000 },
      );
      expect(laterRan).toBe(true);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});

describe("ghostrail config --effective provenance for all new keys", () => {
  it("shows layer provenance for all P0-P2 keys and warns on stripped repo keys", () => {
    const repoToml = `
[factory]
name = "research"

[source]
kind = "linear"
team = "TJ"
[source.eligible]
state = "Todo"
exclude_labels = ["tripwire"]

[agent]
kind = "claude-code"
prompt = "prompts/run.md"
disallowed_tools = ["WebFetch"]

[backend]
kind = "container"
forward_env = ["SHOULD_BE_STRIPPED"]
mounts = ["/etc/hosts:/secrets/hosts:ro"]

[output]
open_as_draft_then_ready = true
allowed_paths = ["reports/**"]
forbidden_paths = [".github/**"]

[respond]
prompt = "prompts/respond.md"
ack = true

[retention]
enabled = true
runs = "14d"
`;
    const deploymentToml = `
[backend]
forward_env = ["LINEAR_API_KEY", "GA4_CRED"]
mounts = ["/srv/ga.json:/secrets/ga.json:ro"]
`;
    const resolved = resolveEffectiveConfig({
      repoToml,
      repoPath: "/repo/ghostrail.toml",
      repoRoot: "/repo",
      deploymentToml,
      deploymentPath: "/home/op/.config/ghostrail/repos/k/config.toml",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const rendered = formatEffectiveConfig(resolved.value);
    expect(rendered).toContain(
      "warning: ignoring repo-committed backend.forward_env, backend.mounts",
    );
    expect(rendered).toContain('agent.disallowed_tools = ["WebFetch"]  # repo');
    expect(rendered).toContain('backend.forward_env = ["LINEAR_API_KEY","GA4_CRED"]  # deployment');
    expect(rendered).toContain("backend.mounts = ");
    expect(rendered).toContain("# deployment");
    expect(rendered).toContain("output.open_as_draft_then_ready = true  # repo");
    expect(rendered).toContain('output.allowed_paths = ["reports/**"]  # repo');
    expect(rendered).toContain('output.forbidden_paths = [".github/**"]  # repo');
    expect(rendered).toContain("respond.ack = true  # repo");
    expect(rendered).toContain('"excludeLabels":["tripwire"]');
    expect(rendered).toContain("retention.enabled = true  # repo");
  });
});

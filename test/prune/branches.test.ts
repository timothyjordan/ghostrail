import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import {
  PRUNE_WATCH_INTERVAL_MS,
  cmdPrune,
  passDidWork,
  pruneMergedBranchesAfterTick,
  shouldPruneOnWatchTick,
} from "../../src/cli/commands.js";
import {
  formatPruneReport,
  normalizeBranchPrefix,
  parseLocalBranches,
  parseWorktreeBranches,
  pruneFactoryBranches,
} from "../../src/prune/index.js";
import { type BranchPrSummary, GhHost, parseBranchPrList } from "../../src/publish/index.js";

async function gitIn(cwd: string, args: readonly string[]): Promise<string> {
  const res = await spawnCollect(["git", ...args], { cwd });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function initTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-prune-"));
  await gitIn(dir, ["init", "-b", "main"]);
  await gitIn(dir, ["config", "user.name", "Test"]);
  await gitIn(dir, ["config", "user.email", "test@example.com"]);
  await writeFile(join(dir, "README.md"), "# repo\n", "utf8");
  await gitIn(dir, ["add", "."]);
  await gitIn(dir, ["commit", "-m", "initial"]);
  return dir;
}

async function createCommitBranch(
  repo: string,
  branch: string,
  file: string,
  content: string,
): Promise<string> {
  await gitIn(repo, ["checkout", "-b", branch, "main"]);
  await writeFile(join(repo, file), content, "utf8");
  await gitIn(repo, ["add", "."]);
  await gitIn(repo, ["commit", "-m", `work on ${branch}`]);
  const sha = await gitIn(repo, ["rev-parse", "HEAD"]);
  await gitIn(repo, ["checkout", "main"]);
  return sha;
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("branch prune parsers", () => {
  it("normalizes branch prefix with a single trailing slash", () => {
    expect(normalizeBranchPrefix("ghostrail")).toBe("ghostrail/");
    expect(normalizeBranchPrefix("ghostrail/")).toBe("ghostrail/");
    expect(normalizeBranchPrefix("  ghostrail///  ")).toBe("ghostrail/");
    expect(normalizeBranchPrefix("   ")).toBe("");
  });

  it("parses git for-each-ref output", () => {
    const parsed = parseLocalBranches("main\tabc123\nghostrail/tj-1\tdef456\n\nmalformed-line\n");
    expect(parsed).toEqual([
      { name: "main", sha: "abc123" },
      { name: "ghostrail/tj-1", sha: "def456" },
    ]);
  });

  it("parses git worktree list --porcelain output", () => {
    const out = [
      "worktree /tmp/repo",
      "HEAD 1111111",
      "branch refs/heads/main",
      "",
      "worktree /tmp/wt-1",
      "HEAD 2222222",
      "branch refs/heads/ghostrail/tj-42",
      "",
      "worktree /tmp/wt-detached",
      "HEAD 3333333",
      "detached",
    ].join("\n");
    expect(parseWorktreeBranches(out)).toEqual(new Set(["main", "ghostrail/tj-42"]));
  });

  it("parses gh pr list --state all output including headRefOid and mergedAt", () => {
    const prs = parseBranchPrList(
      JSON.stringify([
        {
          number: 101,
          state: "MERGED",
          headRefName: "ghostrail/tj-1",
          headRefOid: "aaa111",
          mergedAt: "2026-08-24T10:00:00Z",
        },
        {
          number: 102,
          state: "CLOSED",
          headRefName: "ghostrail/tj-2",
          headRefOid: "bbb222",
          mergedAt: null,
        },
        {
          number: 103,
          state: "OPEN",
          headRefName: "ghostrail/tj-3",
        },
      ]),
    );
    expect(prs).toEqual([
      {
        number: 101,
        state: "merged",
        headBranch: "ghostrail/tj-1",
        headSha: "aaa111",
        mergedAt: "2026-08-24T10:00:00Z",
      },
      {
        number: 102,
        state: "closed",
        headBranch: "ghostrail/tj-2",
        headSha: "bbb222",
      },
      {
        number: 103,
        state: "open",
        headBranch: "ghostrail/tj-3",
      },
    ]);
  });

  it("wires GhHost.listPrsByBranch to gh pr list --state all", async () => {
    const calls: string[][] = [];
    const host = new GhHost(async (args) => {
      calls.push([...args]);
      return {
        exitCode: 0,
        stdout: JSON.stringify([
          { number: 7, state: "MERGED", headRefName: "ghostrail/tj-7", headRefOid: "abc" },
        ]),
        stderr: "",
      };
    }, "owner/repo");

    const prs = await host.listPrsByBranch("ghostrail/tj-7");
    expect(prs).toEqual([
      { number: 7, state: "merged", headBranch: "ghostrail/tj-7", headSha: "abc" },
    ]);
    expect(calls[0]).toEqual([
      "pr",
      "list",
      "--head",
      "ghostrail/tj-7",
      "--state",
      "all",
      "--json",
      "number,state,headRefName,headRefOid,mergedAt,body,url",
      "--repo",
      "owner/repo",
    ]);
  });
});

describe("pruneFactoryBranches (real git repo)", () => {
  it("deletes merged (including squash-merged) factory branches and keeps open, closed-unmerged, worktree, post-merge, and out-of-prefix branches", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);

    // 1. Squash-merged branch: commit is NOT an ancestor of main, but local SHA matches merged PR headSha.
    const squashMergedSha = await createCommitBranch(repo, "ghostrail/tj-merged", "a.txt", "a\n");
    // 2. Open PR branch: must survive.
    const openSha = await createCommitBranch(repo, "ghostrail/tj-open", "b.txt", "b\n");
    // 3. Closed-unmerged PR branch: must survive by default.
    const closedSha = await createCommitBranch(repo, "ghostrail/tj-closed", "c.txt", "c\n");
    // 4. Merged PR branch with extra local commit pushed AFTER merge: must survive.
    const oldMergedSha = await createCommitBranch(repo, "ghostrail/tj-extra", "d.txt", "d1\n");
    await gitIn(repo, ["checkout", "ghostrail/tj-extra"]);
    await writeFile(join(repo, "d2.txt"), "d2\n", "utf8");
    await gitIn(repo, ["add", "."]);
    await gitIn(repo, ["commit", "-m", "post-merge extra commit"]);
    await gitIn(repo, ["checkout", "main"]);
    // 5. Merged PR branch currently checked out in a worktree: must survive.
    const wtBranchSha = await createCommitBranch(repo, "ghostrail/tj-wt", "e.txt", "e\n");
    const wtDir = await mkdtemp(join(tmpdir(), "ghostrail-prune-wt-"));
    tempDirs.push(wtDir);
    await rm(wtDir, { recursive: true, force: true });
    await gitIn(repo, ["worktree", "add", wtDir, "ghostrail/tj-wt"]);
    // 6. Branch outside prefix: must never be examined or deleted.
    await createCommitBranch(repo, "feature/outside-prefix", "f.txt", "f\n");

    const prMap: Record<string, BranchPrSummary[]> = {
      "ghostrail/tj-merged": [
        {
          number: 10,
          state: "merged",
          headBranch: "ghostrail/tj-merged",
          headSha: squashMergedSha,
          mergedAt: "2026-08-20T00:00:00Z",
        },
      ],
      "ghostrail/tj-open": [
        { number: 11, state: "open", headBranch: "ghostrail/tj-open", headSha: openSha },
      ],
      "ghostrail/tj-closed": [
        { number: 12, state: "closed", headBranch: "ghostrail/tj-closed", headSha: closedSha },
      ],
      "ghostrail/tj-extra": [
        {
          number: 13,
          state: "merged",
          headBranch: "ghostrail/tj-extra",
          headSha: oldMergedSha,
          mergedAt: "2026-08-20T00:00:00Z",
        },
      ],
      "ghostrail/tj-wt": [
        {
          number: 14,
          state: "merged",
          headBranch: "ghostrail/tj-wt",
          headSha: wtBranchSha,
          mergedAt: "2026-08-20T00:00:00Z",
        },
      ],
    };

    const host = {
      listPrsByBranch: async (branch: string) => prMap[branch] ?? [],
    };

    // Dry run: lists exactly ghostrail/tj-merged and deletes nothing.
    const dryReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host,
      dryRun: true,
    });
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.deleted).toEqual([]);
    expect(dryReport.wouldDelete).toEqual([
      { branch: "ghostrail/tj-merged", prNumber: 10, prState: "merged" },
    ]);
    expect(formatPruneReport(dryReport)).toContain("dry-run: would delete 1 branch(es):");
    expect(formatPruneReport(dryReport)).toContain("ghostrail/tj-merged");

    // Verify branch still exists after dry run.
    const beforeReal = await gitIn(repo, [
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads",
    ]);
    expect(beforeReal.split("\n")).toContain("ghostrail/tj-merged");

    // Real run: deletes exactly what dry run listed.
    const realReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host,
    });
    expect(realReport.dryRun).toBe(false);
    expect(realReport.wouldDelete).toEqual([]);
    expect(realReport.deleted).toEqual(dryReport.wouldDelete);
    expect(realReport.errors).toEqual([]);
    expect(realReport.skipped).toEqual(
      expect.arrayContaining([
        { branch: "ghostrail/tj-open", reason: "open-pr" },
        { branch: "ghostrail/tj-closed", reason: "closed-unmerged" },
        { branch: "ghostrail/tj-extra", reason: "unmerged-commits" },
        { branch: "ghostrail/tj-wt", reason: "checked-out" },
      ]),
    );

    const remaining = new Set(
      (await gitIn(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n"),
    );
    expect(remaining.has("ghostrail/tj-merged")).toBe(false);
    expect(remaining.has("ghostrail/tj-open")).toBe(true);
    expect(remaining.has("ghostrail/tj-closed")).toBe(true);
    expect(remaining.has("ghostrail/tj-extra")).toBe(true);
    expect(remaining.has("ghostrail/tj-wt")).toBe(true);
    expect(remaining.has("feature/outside-prefix")).toBe(true);
    expect(remaining.has("main")).toBe(true);

    // With includeClosed: true, the closed-unmerged branch whose tip matches headSha is deleted,
    // while a closed-unmerged branch with extra local commits pushed after closing is kept.
    const closedExtraOldSha = await createCommitBranch(
      repo,
      "ghostrail/tj-closed-extra",
      "ce1.txt",
      "ce1\n",
    );
    await gitIn(repo, ["checkout", "ghostrail/tj-closed-extra"]);
    await writeFile(join(repo, "ce2.txt"), "ce2\n", "utf8");
    await gitIn(repo, ["add", "."]);
    await gitIn(repo, ["commit", "-m", "post-close local commit"]);
    await gitIn(repo, ["checkout", "main"]);
    prMap["ghostrail/tj-closed-extra"] = [
      {
        number: 15,
        state: "closed",
        headBranch: "ghostrail/tj-closed-extra",
        headSha: closedExtraOldSha,
      },
    ];

    const closedReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host,
      includeClosed: true,
    });
    expect(closedReport.deleted).toEqual([
      { branch: "ghostrail/tj-closed", prNumber: 12, prState: "closed" },
    ]);
    expect(closedReport.skipped).toEqual(
      expect.arrayContaining([{ branch: "ghostrail/tj-closed-extra", reason: "unmerged-commits" }]),
    );
  });

  it("respects retainMergedMs grace period before pruning merged branches", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);
    const sha = await createCommitBranch(repo, "ghostrail/tj-recent", "r.txt", "r\n");

    const mergedAt = "2026-08-24T12:00:00Z";
    const host = {
      listPrsByBranch: async () => [
        {
          number: 20,
          state: "merged" as const,
          headBranch: "ghostrail/tj-recent",
          headSha: sha,
          mergedAt,
        },
      ],
    };

    const tooSoon = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host,
      retainMergedMs: 24 * 60 * 60 * 1000,
      now: Date.parse("2026-08-24T18:00:00Z"),
    });
    expect(tooSoon.deleted).toEqual([]);
    expect(tooSoon.skipped).toEqual([
      { branch: "ghostrail/tj-recent", reason: "within-retention" },
    ]);

    const afterGrace = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host,
      retainMergedMs: 24 * 60 * 60 * 1000,
      now: Date.parse("2026-08-25T13:00:00Z"),
    });
    expect(afterGrace.deleted).toEqual([
      { branch: "ghostrail/tj-recent", prNumber: 20, prState: "merged" },
    ]);
  });

  it("supports ghostrail prune CLI with --dry-run and --json", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);
    const sha = await createCommitBranch(repo, "ghostrail/tj-cli", "cli.txt", "cli\n");
    await writeFile(
      join(repo, "ghostrail.toml"),
      [
        "[factory]",
        'name = "demo"',
        'base_branch = "main"',
        "",
        "[source]",
        'kind = "github-issues"',
        'repo = "owner/demo"',
        'eligible = { state = "open", label = "factory" }',
        "",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/resolve-issue.md"',
        "",
        "[gate]",
        'commands = ["true"]',
        "",
        "[guardrails]",
        "max_items_per_run = 1",
        "budget_usd_per_item = 1",
        'timeout = "5m"',
        "",
        "[output]",
        'branch_prefix = "ghostrail"',
      ].join("\n"),
      "utf8",
    );

    const host = {
      listPrsByBranch: async (branch: string) =>
        branch === "ghostrail/tj-cli"
          ? [{ number: 55, state: "merged" as const, headBranch: branch, headSha: sha }]
          : [],
    };

    let out = "";
    let err = "";
    const code = await cmdPrune(
      ["--repo", repo, "--dry-run", "--json"],
      {
        out: (t) => {
          out += t;
        },
        err: (t) => {
          err += t;
        },
      },
      {},
      repo,
      { host },
    );
    expect(err).toBe("");
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as {
      dryRun: boolean;
      wouldDelete: unknown[];
      deleted: unknown[];
    };
    expect(parsed.dryRun).toBe(true);
    expect(parsed.deleted).toEqual([]);
    expect(parsed.wouldDelete).toEqual([
      { branch: "ghostrail/tj-cli", prNumber: 55, prState: "merged" },
    ]);
  });

  it("batches PR lookups into one listAllPrs call and surfaces host failures as errors", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);
    const sha1 = await createCommitBranch(repo, "ghostrail/tj-batch-1", "b1.txt", "1\n");
    const sha2 = await createCommitBranch(repo, "ghostrail/tj-batch-2", "b2.txt", "2\n");

    let listAllCalls = 0;
    const batchHost = {
      listAllPrs: async () => {
        listAllCalls++;
        return [
          {
            number: 60,
            state: "merged" as const,
            headBranch: "ghostrail/tj-batch-1",
            headSha: sha1,
          },
          { number: 61, state: "open" as const, headBranch: "ghostrail/tj-batch-2", headSha: sha2 },
        ];
      },
    };
    const report = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host: batchHost,
      dryRun: true,
    });
    expect(listAllCalls).toBe(1);
    expect(report.wouldDelete).toEqual([
      { branch: "ghostrail/tj-batch-1", prNumber: 60, prState: "merged" },
    ]);
    expect(report.skipped).toEqual([{ branch: "ghostrail/tj-batch-2", reason: "open-pr" }]);

    // Host failure must surface in report.errors and never claim "no factory branches to prune."
    const failingHost = {
      listAllPrs: async () => {
        throw new Error("gh auth required");
      },
    };
    const errReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      host: failingHost,
    });
    expect(errReport.errors).toEqual([{ branch: "*", error: "gh auth required" }]);
    const formatted = formatPruneReport(errReport);
    expect(formatted).toContain("error: gh auth required");
    expect(formatted).not.toContain("no factory branches to prune");
  });

  it("prunes merged branches inside the managed bare checkout under stateDir", async () => {
    const repo = await initTempRepo();
    const xdgData = await mkdtemp(join(tmpdir(), "ghostrail-prune-xdg-"));
    tempDirs.push(repo, xdgData);

    await writeFile(
      join(repo, "ghostrail.toml"),
      [
        "[factory]",
        'name = "demo"',
        'base_branch = "main"',
        "",
        "[source]",
        'kind = "github-issues"',
        'repo = "owner/demo"',
        'eligible = { state = "open", label = "factory" }',
        "",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/resolve-issue.md"',
        "",
        "[gate]",
        'commands = ["true"]',
        "",
        "[guardrails]",
        "max_items_per_run = 1",
        "budget_usd_per_item = 1",
        'timeout = "5m"',
        "",
        "[output]",
        'branch_prefix = "ghostrail"',
      ].join("\n"),
      "utf8",
    );

    // Resolve where ghostrail puts the managed bare checkout for this repo,
    // create a bare clone there with a merged factory branch, while `repo` itself
    // has NO ghostrail/* branches.
    const { stateDirFor } = await import("../../src/factory/state.js");
    const { managedCheckoutPath } = await import("../../src/factory/checkout.js");
    const { parseConfig } = await import("../../src/config/load.js");
    const { readFile } = await import("node:fs/promises");
    const parsedCfg = parseConfig(await readFile(join(repo, "ghostrail.toml"), "utf8"));
    if (!parsedCfg.ok) throw new Error("unexpected config parse error");
    const env = { GHOSTRAIL_HOME: xdgData };
    const state = await stateDirFor(repo, parsedCfg.value, env);
    const managedDir = managedCheckoutPath(state.dir);
    await gitIn(repo, ["clone", "--bare", repo, managedDir]);
    const mainSha = await gitIn(managedDir, ["rev-parse", "main"]);
    await gitIn(managedDir, ["branch", "ghostrail/tj-managed", mainSha]);

    let out = "";
    let err = "";
    const code = await cmdPrune(
      ["--repo", repo, "--dry-run", "--json"],
      {
        out: (t) => {
          out += t;
        },
        err: (t) => {
          err += t;
        },
      },
      env,
      repo,
      {
        host: {
          listAllPrs: async () => [
            {
              number: 77,
              state: "merged",
              headBranch: "ghostrail/tj-managed",
              headSha: mainSha,
            },
          ],
        },
      },
    );
    expect(err).toBe("");
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { wouldDelete: unknown[] };
    expect(parsed.wouldDelete).toEqual([
      { branch: "ghostrail/tj-managed", prNumber: 77, prState: "merged" },
    ]);
  });

  it("only falls back to listPrsByBranch when listAllPrs batch is truncated", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);
    const oldSha = await createCommitBranch(repo, "ghostrail/tj-older", "old.txt", "old\n");

    // 1. Complete (non-truncated) batch: 0 items < batchLimit=2, so no-pr branch makes zero fallback calls.
    const nonTruncatedCalls: string[] = [];
    const completeReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      batchLimit: 2,
      host: {
        listAllPrs: async () => [],
        listPrsByBranch: async (branch) => {
          nonTruncatedCalls.push(branch);
          return [];
        },
      },
    });
    expect(nonTruncatedCalls).toEqual([]);
    expect(completeReport.skipped).toEqual([{ branch: "ghostrail/tj-older", reason: "no-pr" }]);

    // 2. Truncated batch: returns batchLimit=1 unrelated PR, so missing branch falls back to listPrsByBranch and is deleted.
    const truncatedCalls: string[] = [];
    const truncatedReport = await pruneFactoryBranches({
      repoPath: repo,
      baseBranch: "main",
      branchPrefix: "ghostrail",
      batchLimit: 1,
      host: {
        listAllPrs: async () => [
          { number: 201, state: "merged", headBranch: "ghostrail/tj-newer", headSha: "deadbeef" },
        ],
        listPrsByBranch: async (branch) => {
          truncatedCalls.push(branch);
          return branch === "ghostrail/tj-older"
            ? [{ number: 3, state: "merged", headBranch: branch, headSha: oldSha }]
            : [];
        },
      },
    });
    expect(truncatedCalls).toEqual(["ghostrail/tj-older"]);
    expect(truncatedReport.deleted).toEqual([
      { branch: "ghostrail/tj-older", prNumber: 3, prState: "merged" },
    ]);
  });

  it("watch tick with [release] configured, no pending release, and idle fix makes no prune calls until PRUNE_WATCH_INTERVAL_MS", async () => {
    const { duePasses } = await import("../../src/loop/schedule.js");
    const start = 1_000_000;
    const now = start + 60_000;

    // Simulate a watch tick where [release] is configured (runs every tick) and respond is not due yet.
    const due = duePasses({
      now,
      intervals: { respond: 5 * 60 * 1000, release: true },
      lastRunAt: { respond: start },
    });
    expect(due).toEqual(["fix", "release"]);

    // Idle fix (empty results) + idle release (undefined): neither counts as work.
    const idleResults: Record<string, unknown> = {
      fix: { lockAcquired: true, results: [] },
      release: undefined,
    };
    const idleDidWork = due.some((pass) => passDidWork(pass, idleResults[pass]));
    expect(idleDidWork).toBe(false);
    expect(shouldPruneOnWatchTick({ now, lastPruneAt: start, didWork: idleDidWork })).toBe(false);

    // Once a release actually runs (defined result) or fix processes an item, prune runs immediately.
    expect(passDidWork("release", { status: "released" })).toBe(true);
    expect(passDidWork("fix", { lockAcquired: true, results: [{ state: "done" }] })).toBe(true);
    expect(passDidWork("respond", [])).toBe(true);
    expect(shouldPruneOnWatchTick({ now, lastPruneAt: start, didWork: true })).toBe(true);

    // After PRUNE_WATCH_INTERVAL_MS, even an idle tick prunes once.
    expect(
      shouldPruneOnWatchTick({
        now: start + PRUNE_WATCH_INTERVAL_MS,
        lastPruneAt: start,
        didWork: false,
      }),
    ).toBe(true);
  });

  it("reads [output].retain_merged_branches in ghostrail.toml and enforces grace period in cmdPrune", async () => {
    const repo = await initTempRepo();
    tempDirs.push(repo);
    const sha = await createCommitBranch(repo, "ghostrail/tj-grace", "g.txt", "g\n");
    await writeFile(
      join(repo, "ghostrail.toml"),
      [
        "[factory]",
        'name = "demo"',
        'base_branch = "main"',
        "",
        "[source]",
        'kind = "github-issues"',
        'repo = "owner/demo"',
        'eligible = { state = "open", label = "factory" }',
        "",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/resolve-issue.md"',
        "",
        "[gate]",
        'commands = ["true"]',
        "",
        "[guardrails]",
        "max_items_per_run = 1",
        "budget_usd_per_item = 1",
        'timeout = "5m"',
        "",
        "[output]",
        'branch_prefix = "ghostrail"',
        'retain_merged_branches = "24h"',
      ].join("\n"),
      "utf8",
    );

    const host = {
      listAllPrs: async () => [
        {
          number: 88,
          state: "merged" as const,
          headBranch: "ghostrail/tj-grace",
          headSha: sha,
          mergedAt: "2026-08-24T12:00:00Z",
        },
      ],
    };

    let out = "";
    const code = await cmdPrune(
      ["--repo", repo, "--json"],
      {
        out: (t) => {
          out += t;
        },
        err: () => {},
      },
      {},
      repo,
      { host, now: Date.parse("2026-08-24T18:00:00Z") },
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { deleted: unknown[]; skipped: unknown[] };
    expect(parsed.deleted).toEqual([]);
    expect(parsed.skipped).toEqual([{ branch: "ghostrail/tj-grace", reason: "within-retention" }]);

    // Verify day unit ("7d"), hours ("24h"), explicit zero ("0h"), and invalid values.
    const { parseConfig } = await import("../../src/config/load.js");
    const makeCfg = (retain: string) =>
      parseConfig(
        [
          "[factory]",
          'name = "demo"',
          'base_branch = "main"',
          "[source]",
          'kind = "github-issues"',
          'repo = "owner/demo"',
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
          "[output]",
          `retain_merged_branches = "${retain}"`,
        ].join("\n"),
      );
    const sevenDays = makeCfg("7d");
    expect(sevenDays.ok).toBe(true);
    if (sevenDays.ok) expect(sevenDays.value.output.retainMergedBranchesMs).toBe(604_800_000);
    const oneDay = makeCfg("24h");
    expect(oneDay.ok).toBe(true);
    if (oneDay.ok) expect(oneDay.value.output.retainMergedBranchesMs).toBe(86_400_000);
    const zeroHours = makeCfg("0h");
    expect(zeroHours.ok).toBe(true);
    if (zeroHours.ok) expect(zeroHours.value.output.retainMergedBranchesMs).toBe(0);
    const invalid = makeCfg("bogus");
    expect(invalid.ok).toBe(false);
  });

  it("pruneMergedBranchesAfterTick targets workRepoPath, logs deletions, skips remotes, and warns on gh errors", async () => {
    const userRepo = await initTempRepo();
    const managedRepo = await mkdtemp(join(tmpdir(), "ghostrail-prune-managed-"));
    tempDirs.push(userRepo, managedRepo);
    await rm(managedRepo, { recursive: true, force: true });

    // Create a branch in the user's checkout that must remain untouched when workRepoPath is set.
    await createCommitBranch(userRepo, "ghostrail/tj-user", "u.txt", "u\n");
    await gitIn(userRepo, ["clone", "--bare", userRepo, managedRepo]);
    const mainSha = await gitIn(managedRepo, ["rev-parse", "main"]);
    await gitIn(managedRepo, ["branch", "ghostrail/tj-tick", mainSha]);

    const { parseConfig } = await import("../../src/config/load.js");
    const parsed = parseConfig(
      [
        "[factory]",
        'name = "demo"',
        'base_branch = "main"',
        "[source]",
        'kind = "github-issues"',
        'repo = "owner/demo"',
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
        "[output]",
        'branch_prefix = "ghostrail"',
      ].join("\n"),
    );
    if (!parsed.ok) throw new Error("unexpected config error");

    const infos: string[] = [];
    const warns: string[] = [];
    const logger = {
      info: (msg: string) => infos.push(msg),
      warn: (msg: string) => warns.push(msg),
      error: () => {},
    };

    // 1. Deletes merged branch in managedRepo, leaves userRepo untouched, logs info.
    await pruneMergedBranchesAfterTick({
      config: parsed.value,
      logger,
      ctx: {
        repoPath: userRepo,
        workRepoPath: managedRepo,
        stateDir: managedRepo,
        linearApiKey: "",
        lock: {} as never,
        ghRunner: async () => ({
          exitCode: 0,
          stdout: JSON.stringify([
            {
              number: 99,
              state: "MERGED",
              headRefName: "ghostrail/tj-tick",
              headRefOid: mainSha,
            },
          ]),
          stderr: "",
        }),
      },
    });
    const managedBranches = (
      await gitIn(managedRepo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    ).split("\n");
    const userBranches = (
      await gitIn(userRepo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    ).split("\n");
    expect(managedBranches).not.toContain("ghostrail/tj-tick");
    expect(userBranches).toContain("ghostrail/tj-user");
    expect(infos).toContain("pruned branch ghostrail/tj-tick (PR #99, merged)");
    expect(warns).toEqual([]);

    // 2. Host failure logs a warning without throwing.
    await gitIn(managedRepo, ["branch", "ghostrail/tj-fail", mainSha]);
    await pruneMergedBranchesAfterTick({
      config: parsed.value,
      logger,
      ctx: {
        repoPath: userRepo,
        workRepoPath: managedRepo,
        stateDir: managedRepo,
        linearApiKey: "",
        lock: {} as never,
        ghRunner: async () => ({ exitCode: 1, stdout: "", stderr: "gh auth failed" }),
      },
    });
    expect(warns.some((w) => w.includes("gh auth failed"))).toBe(true);

    // 3. Remote URL targets are skipped without calling gh.
    let ghCalledForRemote = false;
    await pruneMergedBranchesAfterTick({
      config: parsed.value,
      logger,
      ctx: {
        repoPath: "https://github.com/owner/demo.git",
        stateDir: managedRepo,
        linearApiKey: "",
        lock: {} as never,
        ghRunner: async () => {
          ghCalledForRemote = true;
          return { exitCode: 0, stdout: "[]", stderr: "" };
        },
      },
    });
    expect(ghCalledForRemote).toBe(false);
  });
});

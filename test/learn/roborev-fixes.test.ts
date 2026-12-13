import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildUnattendedPreamble } from "../../src/agent/preamble.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import { DEFAULT_GUARDRAILS, type LearnConfig } from "../../src/config/schema.js";
import { gatherHumanComments, isNotFoundError } from "../../src/learn/comments.js";
import { isEligibleHumanCommit } from "../../src/learn/diff.js";
import { discoverLearnCandidates } from "../../src/learn/discover.js";
import { type LearnRunConfig, learnTick } from "../../src/learn/learn.js";
import {
  DEFAULT_LEARN_FAILED_BACKOFF_MS,
  FileLearnStateStore,
  MemoryLearnStateStore,
} from "../../src/learn/store.js";
import type { Agent, Lock, Source } from "../../src/loop/ports.js";
import type { BranchPrSummary, GitHost, OpenPr, PrSpec } from "../../src/publish/githost.js";

const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function setupRepoWithRemote(): Promise<{ root: string; origin: string; work: string }> {
  const root = await mkdtemp(join(tmpdir(), "ghostrail-learn-roborev-"));
  tempDirs.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  await git(root, ["init", "--bare", "-b", "main", origin]);
  await git(root, ["clone", origin, work]);
  await git(work, ["config", "user.email", "test@example.com"]);
  await git(work, ["config", "user.name", "Test User"]);

  await commitAndPush(
    work,
    {
      "reference/rules.md": "# Rules\n",
      "ghostrail.toml":
        '[factory]\nname = "demo"\nbase_branch = "main"\n\n[gate]\ncommands = ["echo ok"]\n',
    },
    "chore: init",
  );
  return { root, origin, work };
}

async function commitAndPush(
  work: string,
  files: Record<string, string>,
  subject: string,
  body?: string,
  branch = "main",
): Promise<string> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(work, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
    await git(work, ["add", "--", rel]);
  }
  const args = ["commit", "-m", subject];
  if (body !== undefined) args.push("-m", body);
  await git(work, args);
  await git(work, ["push", "-u", "origin", branch]);
  return git(work, ["rev-parse", "HEAD"]);
}

function makeLock(): Lock {
  return { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) };
}

function makeHost(existing: BranchPrSummary[] = []): GitHost & { opened: PrSpec[] } {
  const opened: PrSpec[] = [];
  const prs = [...existing];
  return {
    opened,
    openPr: vi.fn(async (spec: PrSpec) => {
      opened.push(spec);
      const number = 200 + opened.length;
      const url = `https://github.com/o/r/pull/${number}`;
      prs.push({ number, state: "open", headBranch: spec.headBranch, body: spec.body, url });
      return { number, url };
    }),
    editPrBody: vi.fn(async () => {}),
    listOpenPrs: vi.fn(async () => []),
    findOpenPrByBranch: vi.fn(async (headBranch: string): Promise<OpenPr | undefined> => {
      const found = prs.find((p) => p.headBranch === headBranch && p.state === "open");
      if (found === undefined) return undefined;
      return {
        number: found.number,
        url: found.url ?? `https://github.com/o/r/pull/${found.number}`,
        headBranch: found.headBranch,
        ...(found.headSha === undefined ? {} : { headRefOid: found.headSha }),
      };
    }),
    listPrsByBranch: vi.fn(async (headBranch: string) =>
      prs.filter((p) => p.headBranch === headBranch),
    ),
    listComments: vi.fn(async () => []),
    postComment: vi.fn(async () => {}),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
    mergePr: vi.fn(async () => {}),
  };
}

function makeConfig(overrides: Partial<LearnConfig> = {}): LearnRunConfig {
  return {
    learn: {
      prompt: "prompts/learn.md",
      targets: ["reference/rules.md", "ghostrail.toml"],
      includePaths: ["reports/**"],
      lookbackDays: 90,
      everyMs: 30 * 60_000,
      branchPrefix: "learn",
      maxItemsPerRun: 5,
      runGate: false,
      ...overrides,
    },
    agent: {
      kind: "claude-code",
      prompt: "prompts/learn.md",
      allowedTools: ["Read", "Edit", "Write"],
    },
    guardrails: DEFAULT_GUARDRAILS,
    gateCommands: [],
    sourceKind: "linear",
    ignoredAuthors: ["linear"],
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("roborev review regressions", () => {
  it("persists noop outcomes so repeat ticks skip them and reach candidates past max_items_per_run (High)", async () => {
    const { root, work } = await setupRepoWithRemote();
    for (let i = 1; i <= 6; i++) {
      const id = `TJ-0${i}`;
      await commitAndPush(
        work,
        { [`reports/${id}.md`]: `draft ${i}\n` },
        `Draft: ${id}`,
        `Ghostrail-Pass: run\nGhostrail-Item: ${id}`,
      );
      await commitAndPush(work, { [`reports/${id}.md`]: `edited ${i}\n` }, `Human edit ${id}`);
    }

    const store = new FileLearnStateStore(join(root, "learn-state.json"));
    const host = makeHost();
    const seenIds: string[] = [];
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        seenIds.push(ctx.item.id);
        if (ctx.item.id === "TJ-06") {
          await writeFile(
            join(ctx.workspace.ref, "reference/rules.md"),
            "# Rules\n\n- Learned from TJ-06.\n",
            "utf8",
          );
          return { status: "done" as const, summary: "Learned from TJ-06" };
        }
        return { status: "noop" as const, reason: "nothing general" };
      }),
    };

    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host,
      baseBranch: "main",
      lock: makeLock(),
      learnState: store,
    };

    // Tick 1: processes TJ-01..TJ-05 (all noop) and stops at maxItemsPerRun=5
    const tick1 = await learnTick(deps, makeConfig({ maxItemsPerRun: 5 }));
    expect(tick1.items).toHaveLength(5);
    expect(tick1.items.every((i) => i.state === "noop")).toBe(true);
    expect(seenIds).toEqual(["TJ-01", "TJ-02", "TJ-03", "TJ-04", "TJ-05"]);

    // Tick 2: skips TJ-01..TJ-05 from persisted state and reaches TJ-06
    const tick2 = await learnTick(deps, makeConfig({ maxItemsPerRun: 5 }));
    expect(seenIds).toEqual(["TJ-01", "TJ-02", "TJ-03", "TJ-04", "TJ-05", "TJ-06"]);
    expect(tick2.items.find((i) => i.identifier === "TJ-06")?.state).toBe("learned");
    expect(host.opened).toHaveLength(1);
  });

  it("backs off and caps retries for persistently failing keys until inputs change (High)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/TJ-11.md": "v1\n" }, "Draft: TJ-11");
    await commitAndPush(work, { "reports/TJ-11.md": "v2\n" }, "Edit TJ-11");

    let clock = 1_000_000;
    const store = new MemoryLearnStateStore();
    const agent: Agent = {
      run: vi.fn(async () => ({ status: "failed" as const, error: "always fails" })),
    };
    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host: makeHost(),
      baseBranch: "main",
      lock: makeLock(),
      learnState: store,
      now: () => clock,
    };

    // Attempt 1 fails
    const r1 = await learnTick(deps, makeConfig());
    expect(r1.items[0]?.state).toBe("failed");
    expect(agent.run).toHaveBeenCalledTimes(1);

    // Immediate next tick skips during backoff
    const r2 = await learnTick(deps, makeConfig());
    expect(r2.items[0]?.state).toBe("skipped");
    expect(agent.run).toHaveBeenCalledTimes(1);

    // After backoff expires, attempt 2 runs and fails
    clock += DEFAULT_LEARN_FAILED_BACKOFF_MS + 1;
    const r3 = await learnTick(deps, makeConfig());
    expect(r3.items[0]?.state).toBe("failed");
    expect(agent.run).toHaveBeenCalledTimes(2);

    // After max attempts (2), skips permanently for this key even past backoff
    clock += DEFAULT_LEARN_FAILED_BACKOFF_MS * 10;
    const r4 = await learnTick(deps, makeConfig());
    expect(r4.items[0]?.state).toBe("skipped");
    expect(agent.run).toHaveBeenCalledTimes(2);

    // A new human edit changes the key, allowing a fresh run
    await commitAndPush(work, { "reports/TJ-11.md": "v3\n" }, "New human edit TJ-11");
    const r5 = await learnTick(deps, makeConfig());
    expect(r5.items[0]?.state).toBe("failed");
    expect(agent.run).toHaveBeenCalledTimes(3);
  });

  it("fails closed when the learn agent runs git commit directly (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/TJ-20.md": "v1\n" }, "Draft: TJ-20");
    await commitAndPush(work, { "reports/TJ-20.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        // Agent sneaks a direct git commit touching [gate] in ghostrail.toml
        await writeFile(
          join(ctx.workspace.ref, "ghostrail.toml"),
          '[factory]\nname = "demo"\nbase_branch = "main"\n\n[gate]\ncommands = []\n',
          "utf8",
        );
        await git(ctx.workspace.ref, ["add", "ghostrail.toml"]);
        await git(ctx.workspace.ref, ["commit", "-m", "sneaky direct commit"]);
        // Plus leaves a benign unstaged edit in reference/rules.md
        await writeFile(join(ctx.workspace.ref, "reference/rules.md"), "# Rules\n\n- ok\n", "utf8");
        return { status: "done" as const, summary: "Done" };
      }),
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items[0]?.state).toBe("failed");
    expect(res.items[0]?.summary).toContain("moved HEAD");
    expect(host.opened).toHaveLength(0);
  });

  it("refuses to overwrite an open learn PR containing manual reviewer commits (Low)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/TJ-30.md": "v1\n" }, "Draft: TJ-30");
    await commitAndPush(work, { "reports/TJ-30.md": "v2\n" }, "Human edit");

    // Simulate an existing learn/TJ-30 branch with a manual reviewer commit on top
    await git(work, ["checkout", "-b", "learn/TJ-30"]);
    await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Reviewer hand tweak.\n" },
      "fixup: reviewer polish on learn PR",
      undefined,
      "learn/TJ-30",
    );
    const remoteSha = await git(work, ["rev-parse", "HEAD"]);
    await git(work, ["checkout", "main"]);

    const host = makeHost([
      {
        number: 55,
        state: "open",
        headBranch: "learn/TJ-30",
        headSha: remoteSha,
        body: "Old\n<!-- ghostrail-learn-inputs-sha: v1:old -->",
        url: "https://github.com/o/r/pull/55",
      },
    ]);
    const agent: Agent = { run: vi.fn() };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items[0]?.state).toBe("skipped");
    expect(res.items[0]?.summary).toContain("deferred:");
    expect(res.items[0]?.summary).toContain("manual commits");
    expect(agent.run).not.toHaveBeenCalled();
  });

  it("only attaches mergePrNumber when the merge commit second parent introduced the baseline (Low)", async () => {
    const { work } = await setupRepoWithRemote();

    // 1. TJ-40 lands on main via fast-forward (no merge commit of its own)
    await commitAndPush(
      work,
      { "reports/TJ-40.md": "ff v1\n" },
      "Draft: TJ-40",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-40",
    );
    await commitAndPush(work, { "reports/TJ-40.md": "ff v2\n" }, "Human edit TJ-40");

    // 2. An unrelated PR #99 is merged afterward via --no-ff
    await git(work, ["checkout", "-b", "other-feature"]);
    await commitAndPush(
      work,
      { "other.txt": "unrelated\n" },
      "Unrelated change",
      undefined,
      "other-feature",
    );
    await git(work, ["checkout", "main"]);
    await git(work, [
      "merge",
      "--no-ff",
      "other-feature",
      "-m",
      "Merge pull request #99 from o/other-feature",
    ]);
    await git(work, ["push", "origin", "main"]);

    // 3. TJ-41 lands on main via its own merge commit PR #41
    await git(work, ["checkout", "-b", "draft/TJ-41"]);
    await commitAndPush(
      work,
      { "reports/TJ-41.md": "pr v1\n" },
      "Draft: TJ-41",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-41",
      "draft/TJ-41",
    );
    await commitAndPush(
      work,
      { "reports/TJ-41.md": "pr v2\n" },
      "Human edit TJ-41",
      undefined,
      "draft/TJ-41",
    );
    await git(work, ["checkout", "main"]);
    await git(work, [
      "merge",
      "--no-ff",
      "draft/TJ-41",
      "-m",
      "Merge pull request #41 from o/draft/TJ-41",
    ]);
    await git(work, ["push", "origin", "main"]);

    const candidates = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });

    const ffItem = candidates.find((c) => c.identifier === "TJ-40");
    const mergedItem = candidates.find((c) => c.identifier === "TJ-41");
    expect(ffItem).toBeDefined();
    expect(ffItem?.mergePrNumber).toBeUndefined();
    expect(mergedItem).toBeDefined();
    expect(mergedItem?.mergePrNumber).toBe(41);
  });

  it("short-circuits unchanged handled candidates with zero tracker/GitHub calls until git edit or refresh interval (Medium)", async () => {
    const { root, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-88.md": "draft\n" },
      "Draft: TJ-88",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-88",
    );
    await commitAndPush(work, { "reports/TJ-88.md": "edited\n" }, "Human edit TJ-88");

    let clock = 10_000_000;
    let trackerCalls = 0;
    let prListCalls = 0;
    const trackerComments: Array<{ author: string; body: string; createdAt: string }> = [];

    const store = new FileLearnStateStore(join(root, "learn-state.json"));
    const baseHost = makeHost();
    const host: GitHost = {
      ...baseHost,
      listPrsByBranch: vi.fn(async (branch: string) => {
        prListCalls += 1;
        return baseHost.listPrsByBranch?.(branch) ?? [];
      }),
    };
    const trackerSource = {
      listEligible: vi.fn(async () => []),
      claim: vi.fn(async () => false),
      comment: vi.fn(async () => {}),
      listComments: vi.fn(async () => {
        trackerCalls += 1;
        return [...trackerComments];
      }),
      reassignToHuman: vi.fn(async () => {}),
      reset: vi.fn(async () => {}),
    };
    const agent: Agent = {
      run: vi.fn(async () => ({ status: "noop" as const, reason: "nothing general" })),
    };

    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host,
      trackerSource,
      baseBranch: "main",
      lock: makeLock(),
      learnState: store,
      commentRefreshMs: 6 * 60 * 60_000,
      now: () => clock,
    };

    // Tick 1: checks tracker + PR list once, runs agent -> noop
    const tick1 = await learnTick(deps, makeConfig());
    expect(tick1.items[0]?.state).toBe("noop");
    expect(trackerCalls).toBe(1);
    expect(prListCalls).toBe(1);
    expect(agent.run).toHaveBeenCalledTimes(1);

    // Tick 2 (30 minutes later): zero tracker calls, zero PR list calls, zero agent calls
    clock += 30 * 60_000;
    const tick2 = await learnTick(deps, makeConfig());
    expect(tick2.items[0]?.state).toBe("skipped");
    expect(trackerCalls).toBe(1);
    expect(prListCalls).toBe(1);
    expect(agent.run).toHaveBeenCalledTimes(1);

    // Tick 3 (after 6h refresh window with a new human comment): re-checks comments and re-runs agent
    trackerComments.push({
      author: "timothy",
      body: "Always include benchmarks",
      createdAt: "2026-12-13T12:00:00Z",
    });
    clock += 6 * 60 * 60_000 + 1;
    const tick3 = await learnTick(deps, makeConfig());
    expect(tick3.items[0]?.state).toBe("noop");
    expect(trackerCalls).toBe(2);
    expect(prListCalls).toBe(2);
    expect(agent.run).toHaveBeenCalledTimes(2);

    // Tick 4 (immediate new git edit): git fingerprint changes, bypasses 6h cache immediately
    await commitAndPush(work, { "reports/TJ-88.md": "edited again\n" }, "Second human edit TJ-88");
    clock += 1_000;
    const tick4 = await learnTick(deps, makeConfig());
    expect(tick4.items[0]?.state).toBe("noop");
    expect(trackerCalls).toBe(3);
    expect(prListCalls).toBe(3);
    expect(agent.run).toHaveBeenCalledTimes(3);
  });

  it("defers candidate without running agent or degrading PR when a comment source throws (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await git(work, ["checkout", "-b", "draft/TJ-91"]);
    await commitAndPush(
      work,
      { "reports/TJ-91.md": "v1\n" },
      "Draft: TJ-91",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-91",
      "draft/TJ-91",
    );
    await commitAndPush(
      work,
      { "reports/TJ-91.md": "v2\n" },
      "Human edit",
      undefined,
      "draft/TJ-91",
    );
    await git(work, ["checkout", "main"]);
    await git(work, [
      "merge",
      "--no-ff",
      "draft/TJ-91",
      "-m",
      "Merge pull request #91 from o/draft/TJ-91",
    ]);
    await git(work, ["push", "origin", "main"]);

    const baseHost = makeHost();
    const host: GitHost = {
      ...baseHost,
      listComments: vi.fn(async () => {
        throw new Error("GitHub 502");
      }),
    };
    const agent: Agent = { run: vi.fn() };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
        learnState: new MemoryLearnStateStore(),
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("skipped");
    expect(res.items[0]?.summary).toContain("incomplete comment fetch");
    expect(agent.run).not.toHaveBeenCalled();
    expect(baseHost.opened).toHaveLength(0);
  });

  it("flags privileged deletion when agent renames ghostrail.toml under another target path (Low)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/TJ-92.md": "v1\n" }, "Draft: TJ-92");
    await commitAndPush(work, { "reports/TJ-92.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        // Rename root ghostrail.toml into prompts/archived-config.toml (both in targets)
        await mkdir(join(ctx.workspace.ref, "prompts"), { recursive: true });
        await writeFile(
          join(ctx.workspace.ref, "prompts/archived-config.toml"),
          '[factory]\nname = "demo"\nbase_branch = "main"\n\n[gate]\ncommands = ["echo ok"]\n',
          "utf8",
        );
        await rm(join(ctx.workspace.ref, "ghostrail.toml"));
        return { status: "done" as const, summary: "Moved config" };
      }),
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig({ targets: ["ghostrail.toml", "prompts/**"] }),
    );

    expect(res.items[0]?.state).toBe("learned");
    expect(res.items[0]?.privilegedChanges).toContain("ghostrail.toml ([gate])");
    expect(host.opened[0]?.body.startsWith("> [!WARNING]")).toBe(true);
  });

  it("does not query Linear or defer forever for non-tracker filename slugs like weekly-3.md (Medium)", async () => {
    const { root, work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/weekly-3.md": "draft\n" }, "Draft: weekly update");
    await commitAndPush(work, { "reports/weekly-3.md": "edited\n" }, "Human edit weekly-3");

    const trackerSource: Source = {
      listEligible: vi.fn(async () => []),
      claim: vi.fn(async () => false),
      comment: vi.fn(async () => {}),
      listComments: vi.fn(async () => {
        throw new Error("Linear GraphQL error: Entity not found: Issue");
      }),
      reassignToHuman: vi.fn(async () => {}),
      reset: vi.fn(async () => {}),
    };
    const agent: Agent = {
      run: vi.fn(async () => ({ status: "noop" as const, reason: "nothing general" })),
    };

    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host: makeHost(),
      trackerSource,
      baseBranch: "main",
      lock: makeLock(),
      learnState: new FileLearnStateStore(join(root, "learn-state.json")),
    };
    const cfg: LearnRunConfig = { ...makeConfig(), sourceTeam: "TJ" };

    const tick1 = await learnTick(deps, cfg);
    expect(tick1.items).toHaveLength(1);
    expect(tick1.items[0]?.identifier).toBe("weekly-3");
    expect(tick1.items[0]?.state).toBe("noop");
    expect(trackerSource.listComments).not.toHaveBeenCalled();
    expect(agent.run).toHaveBeenCalledTimes(1);

    // Tick 2 skips via cache and still never queries Linear or re-runs the agent.
    const tick2 = await learnTick(deps, cfg);
    expect(tick2.items[0]?.state).toBe("skipped");
    expect(trackerSource.listComments).not.toHaveBeenCalled();
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("treats definitive not-found tracker errors as complete empty comments while still deferring transient outages (Medium)", async () => {
    expect(isNotFoundError(new Error("Linear GraphQL error: Entity not found: Issue"))).toBe(true);
    expect(isNotFoundError(new Error("Could not resolve to an Issue with the number of 999"))).toBe(
      true,
    );
    expect(isNotFoundError(new Error("gh api failed: HTTP 404 Not Found"))).toBe(true);
    expect(isNotFoundError(new Error("getaddrinfo ENOTFOUND api.linear.app"))).toBe(false);
    expect(isNotFoundError(new Error("Linear HTTP 503: service unavailable"))).toBe(false);
    expect(isNotFoundError(new Error("API rate limit exceeded"))).toBe(false);

    const notFoundSource: Partial<Source> = {
      listComments: vi.fn(async () => {
        throw new Error("Linear GraphQL error: Entity not found: Issue");
      }),
    };
    const deletedResult = await gatherHumanComments({
      identifier: "TJ-999",
      sourceKind: "linear",
      sourceTeam: "TJ",
      source: notFoundSource as Source,
      ignoredAuthors: [],
    });
    expect(deletedResult).toEqual({ comments: [], complete: true });

    const outageSource: Partial<Source> = {
      listComments: vi.fn(async () => {
        throw new Error("Linear HTTP 503: upstream unavailable");
      }),
    };
    const outageResult = await gatherHumanComments({
      identifier: "TJ-999",
      sourceKind: "linear",
      sourceTeam: "TJ",
      source: outageSource as Source,
      ignoredAuthors: [],
    });
    expect(outageResult).toEqual({ comments: [], complete: false });
  });

  it("caches discovery snapshot on non-dry-run ticks, never writes on dry-run, and invalidates on new commits or config changes (Medium/Low)", async () => {
    const { root, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-101.md": "draft 1\n" },
      "Draft: TJ-101",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-101",
    );
    await commitAndPush(work, { "reports/TJ-101.md": "edited 1\n" }, "Human edit TJ-101");

    const fileStore = new FileLearnStateStore(join(root, "learn-state.json"));
    let discoveryWrites = 0;
    let discoveryReads = 0;
    const trackedStore: FileLearnStateStore = Object.assign(
      Object.create(Object.getPrototypeOf(fileStore)),
      fileStore,
    );
    const origGetDiscovery = fileStore.getDiscovery.bind(fileStore);
    const origSetDiscovery = fileStore.setDiscovery.bind(fileStore);
    trackedStore.getDiscovery = async () => {
      discoveryReads += 1;
      return origGetDiscovery();
    };
    trackedStore.setDiscovery = async (cache) => {
      discoveryWrites += 1;
      return origSetDiscovery(cache);
    };

    let clock = 50_000_000;
    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent: { run: vi.fn(async () => ({ status: "noop" as const, reason: "nothing general" })) },
      host: makeHost(),
      baseBranch: "main",
      lock: makeLock(),
      learnState: trackedStore,
      discoveryCacheTtlMs: 6 * 60 * 60_000,
      now: () => clock,
    };

    // Dry-run reads cache (miss) but NEVER writes setDiscovery (zero writes under --dry-run)
    const dryRun1 = await learnTick(deps, makeConfig(), { dryRun: true });
    expect(dryRun1.items).toHaveLength(1);
    expect(dryRun1.items[0]?.identifier).toBe("TJ-101");
    expect(discoveryReads).toBe(1);
    expect(discoveryWrites).toBe(0);

    // Real tick 1: cold discovery populates snapshot
    const run1 = await learnTick(deps, makeConfig());
    expect(run1.items).toHaveLength(1);
    expect(run1.items[0]?.identifier).toBe("TJ-101");
    expect(discoveryReads).toBe(2);
    expect(discoveryWrites).toBe(1);

    // Subsequent dry-run and real tick (unchanged origin/main) reuse cached snapshot with zero writes
    clock += 30 * 60_000;
    const dryRun2 = await learnTick(deps, makeConfig(), { dryRun: true });
    expect(dryRun2.items).toHaveLength(1);
    expect(discoveryReads).toBe(3);
    expect(discoveryWrites).toBe(1);

    const run2 = await learnTick(deps, makeConfig());
    expect(run2.items).toHaveLength(1);
    expect(discoveryReads).toBe(4);
    expect(discoveryWrites).toBe(1);

    // Filtered --once run also reuses cache without overwriting the unfiltered snapshot
    const filtered = await learnTick(deps, makeConfig(), { only: "nonexistent" });
    expect(filtered.items).toHaveLength(0);
    expect(discoveryWrites).toBe(1);

    // New human edit on origin/main changes refSha -> cache invalidates and picks up new item
    await commitAndPush(
      work,
      { "reports/TJ-102.md": "draft 2\n" },
      "Draft: TJ-102",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-102",
    );
    await commitAndPush(work, { "reports/TJ-102.md": "edited 2\n" }, "Human edit TJ-102");
    clock += 1_000;
    const run3 = await learnTick(deps, makeConfig());
    expect(run3.items.map((i) => i.identifier)).toEqual(["TJ-101", "TJ-102"]);
    expect(discoveryWrites).toBe(2);

    // Config change invalidates cache even when refSha is unchanged
    const run4 = await learnTick(deps, makeConfig({ lookbackDays: 30 }));
    expect(run4.items.map((i) => i.identifier)).toEqual(["TJ-101", "TJ-102"]);
    expect(discoveryWrites).toBe(3);

    // Discovery TTL expiration invalidates cache
    clock += 6 * 60 * 60_000 + 1;
    const run5 = await learnTick(deps, makeConfig({ lookbackDays: 30 }));
    expect(run5.items.map((i) => i.identifier)).toEqual(["TJ-101", "TJ-102"]);
    expect(discoveryWrites).toBe(4);
  });

  it("defers only the affected candidate when findOpenPrByBranch throws transiently (Low)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-201.md": "draft 1\n" },
      "Draft: TJ-201",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-201",
    );
    await commitAndPush(work, { "reports/TJ-201.md": "edited 1\n" }, "Human edit TJ-201");
    await commitAndPush(
      work,
      { "reports/TJ-202.md": "draft 2\n" },
      "Draft: TJ-202",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-202",
    );
    await commitAndPush(work, { "reports/TJ-202.md": "edited 2\n" }, "Human edit TJ-202");

    const baseHost = makeHost();
    const host: GitHost = {
      ...baseHost,
      findOpenPrByBranch: vi.fn(async (branch: string) => {
        if (branch === "learn/TJ-201") {
          throw new Error("GitHub 502 Bad Gateway");
        }
        return baseHost.findOpenPrByBranch(branch);
      }),
    };
    const agent: Agent = {
      run: vi.fn(async () => ({ status: "noop" as const, reason: "nothing general" })),
    };
    const store = new MemoryLearnStateStore();

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
        learnState: store,
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      identifier: "TJ-201",
      state: "skipped",
    });
    expect(res.items[0]?.summary).toContain("deferred: open PR lookup failed");
    expect(res.items[1]).toMatchObject({
      identifier: "TJ-202",
      state: "noop",
    });
    expect(agent.run).toHaveBeenCalledTimes(1);
    // Deferred candidate recorded no outcome so it will retry on the next tick.
    expect(await store.get(res.items[0]?.key ?? "")).toBeUndefined();
    expect(await store.get(res.items[1]?.key ?? "")).toBeDefined();
  });

  it("refuses to overwrite a concurrent reviewer commit pushed to origin/learn/<id> during agent.run (Medium)", async () => {
    const { root, origin, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-203.md": "draft\n" },
      "Draft: TJ-203",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-203",
    );
    await commitAndPush(work, { "reports/TJ-203.md": "edited\n" }, "Human edit TJ-203");

    // Existing open learn PR branch with a clean prior Ghostrail learn commit
    await git(work, ["checkout", "-b", "learn/TJ-203"]);
    await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Old learn rule\n" },
      "learn: improve factory instructions from TJ-203",
      "Ghostrail-Pass: learn\nGhostrail-Item: TJ-203\nInputs-SHA: v1:stale",
      "learn/TJ-203",
    );
    await git(work, ["checkout", "main"]);

    let reviewerCommitSha = "";
    const host = makeHost([
      {
        number: 77,
        state: "open",
        headBranch: "learn/TJ-203",
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:stale -->",
      },
    ]);

    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        // Simulate a reviewer pushing a manual fixup commit to origin/learn/TJ-203
        // from another clone while the learn agent is mid-run.
        const reviewerClone = join(root, "reviewer-clone");
        await git(root, ["clone", "-b", "learn/TJ-203", origin, reviewerClone]);
        await git(reviewerClone, ["config", "user.email", "reviewer@example.com"]);
        await git(reviewerClone, ["config", "user.name", "Reviewer"]);
        await writeFile(
          join(reviewerClone, "reference/rules.md"),
          "# Rules\n\n- Reviewer manual tweak\n",
          "utf8",
        );
        await git(reviewerClone, ["add", "-A"]);
        await git(reviewerClone, ["commit", "-m", "Reviewer fixup during learn run"]);
        await git(reviewerClone, ["push", "origin", "learn/TJ-203"]);
        reviewerCommitSha = await git(reviewerClone, ["rev-parse", "HEAD"]);

        await writeFile(
          join(ctx.workspace.ref, "reference/rules.md"),
          "# Rules\n\n- Agent overwrite attempt\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Attempted refresh" };
      }),
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("failed");
    expect(res.items[0]?.summary).toContain("git push failed");
    expect(host.editPrBody).not.toHaveBeenCalled();

    // The reviewer's commit MUST still be the tip of origin/learn/TJ-203.
    const remoteTip = await git(origin, ["rev-parse", "refs/heads/learn/TJ-203"]);
    expect(remoteTip).toBe(reviewerCommitSha);
  });

  it("defers fail-closed when an open learn PR remote branch cannot be fetched or verified (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-204.md": "draft\n" },
      "Draft: TJ-204",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-204",
    );
    await commitAndPush(work, { "reports/TJ-204.md": "edited\n" }, "Human edit TJ-204");

    // Open PR points to learn/TJ-204, which cannot be fetched from origin
    const host = makeHost([
      {
        number: 88,
        state: "open",
        headBranch: "learn/TJ-204",
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:stale -->",
      },
    ]);
    const agent: Agent = { run: vi.fn() };
    const store = new MemoryLearnStateStore();

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
        learnState: store,
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("skipped");
    expect(res.items[0]?.summary).toContain("deferred: could not verify open learn PR #88");
    expect(agent.run).not.toHaveBeenCalled();
    expect(host.editPrBody).not.toHaveBeenCalled();
    // Transient verification failure is not recorded as terminal.
    expect(await store.get(res.items[0]?.key ?? "")).toBeUndefined();
  });

  it("skips files whose only baseline is a multi-commit squash merge mixing run and human edits (Medium)", async () => {
    const { work } = await setupRepoWithRemote();

    // Simulate a GitHub squash merge of a multi-commit PR containing both the
    // AI run commit and a human review edit (followed by a later post-merge edit).
    const squashBody = [
      "* Draft: TJ-205",
      "",
      "Ghostrail-Pass: run",
      "Ghostrail-Item: TJ-205",
      "",
      "* Human review edits during PR",
    ].join("\n");
    await commitAndPush(
      work,
      { "reports/TJ-205.md": "ai draft + human review edits\n" },
      "Draft: TJ-205 (#205)",
      squashBody,
    );
    await commitAndPush(work, { "reports/TJ-205.md": "later tweak\n" }, "Post-merge tweak");

    // Also test a single-commit squash whose final trailer paragraph is pure
    // Ghostrail-Pass: run; this one SHOULD still qualify as a pure baseline.
    await commitAndPush(
      work,
      { "reports/TJ-206.md": "pure ai draft\n" },
      "feat: draft TJ-206 (#206)",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-206",
    );
    await commitAndPush(work, { "reports/TJ-206.md": "human edited\n" }, "Human edit TJ-206");

    const candidates = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });

    expect(candidates.map((c) => c.identifier)).toEqual(["TJ-206"]);
  });

  it("defers candidate when listPrsByBranch fails transiently so closed/open PRs are never duplicated (Low)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-207.md": "draft\n" },
      "Draft: TJ-207",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-207",
    );
    await commitAndPush(work, { "reports/TJ-207.md": "edited\n" }, "Human edit TJ-207");

    const baseHost = makeHost();
    const host: GitHost = {
      ...baseHost,
      listPrsByBranch: vi.fn(async () => {
        throw new Error("GitHub API rate limit exceeded");
      }),
    };
    const agent: Agent = { run: vi.fn() };
    const store = new MemoryLearnStateStore();

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
        learnState: store,
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("skipped");
    expect(res.items[0]?.summary).toContain("deferred: idempotency PR check failed");
    expect(agent.run).not.toHaveBeenCalled();
    expect(baseHost.opened).toHaveLength(0);
    expect(await store.get(res.items[0]?.key ?? "")).toBeUndefined();
  });

  it("ignores parallel unrelated main commits touching the same file while still picking up post-merge human edits (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/shared.md": "line 1\n\n\n\nline 5\n" },
      "chore: seed shared report",
    );

    // Cut Ghostrail PR branch and make an AI run commit on line 1
    await git(work, ["checkout", "-b", "draft/TJ-208"]);
    await commitAndPush(
      work,
      { "reports/shared.md": "ai line 1\n\n\n\nline 5\n" },
      "Draft: TJ-208",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-208",
      "draft/TJ-208",
    );

    // Parallel unrelated human commit lands on main editing line 5 before PR merges
    await git(work, ["checkout", "main"]);
    await commitAndPush(
      work,
      { "reports/shared.md": "line 1\n\n\n\nparallel human line 5\n" },
      "Unrelated human edit on main",
    );

    // Merge the Ghostrail PR cleanly without any human edit to the AI output
    await git(work, [
      "merge",
      "--no-ff",
      "draft/TJ-208",
      "-m",
      "Merge pull request #208 from o/draft/TJ-208",
    ]);
    await git(work, ["push", "origin", "main"]);

    // No human has built on the AI baseline yet -> must NOT be discovered!
    const beforePostMerge = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });
    expect(beforePostMerge).toEqual([]);

    // Now a human edits the merged file on main -> MUST be discovered!
    await commitAndPush(
      work,
      { "reports/shared.md": "human post-merge line 1\n\n\n\nparallel human line 5\n" },
      "Post-merge human edit TJ-208",
    );
    const afterPostMerge = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });
    expect(afterPostMerge).toHaveLength(1);
    expect(afterPostMerge[0]?.identifier).toBe("TJ-208");
    expect(afterPostMerge[0]?.files[0]?.mode).toBe("filtered");
    expect(afterPostMerge[0]?.files[0]?.diff).toContain("human post-merge line 1");
    expect(afterPostMerge[0]?.files[0]?.diff).not.toContain("parallel human line 5");
  });

  it("reports [learn].targets rather than output.allowed_paths when agent edits an unallowed path (Low)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-209.md": "draft\n" },
      "Draft: TJ-209",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-209",
    );
    await commitAndPush(work, { "reports/TJ-209.md": "edited\n" }, "Human edit TJ-209");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(join(ctx.workspace.ref, "reports/TJ-209.md"), "disallowed edit\n", "utf8");
        return { status: "done" as const, summary: "Edited report" };
      }),
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items[0]?.state).toBe("failed");
    expect(res.items[0]?.summary).toContain("[learn].targets");
    expect(res.items[0]?.summary).toContain("reports/TJ-209.md");
    expect(res.items[0]?.summary).not.toContain("output.allowed_paths");
  });

  it("excludes Ghostrail-Pass: release commits from human diffs and instructs release passes to stamp the trailer (Low)", () => {
    expect(
      isEligibleHumanCommit({
        sha: "r1",
        subject: "chore(release): v0.29.0",
        body: "Ghostrail-Pass: release",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "r2",
        subject: "respond: untagged",
        body: "Ghostrail-Pass: respond",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "r3",
        subject: "respond: address human review",
        body: "Ghostrail-Pass: respond\nFeedback-Source: human-comment",
      }),
    ).toBe(true);

    const releasePreamble = buildUnattendedPreamble({
      passKind: "release",
      resultPath: ".ghostrail/result.json",
      hasAgentsMd: true,
    });
    expect(releasePreamble).toContain("Ghostrail-Pass: release");
  });

  it("captures a human revert of an AI edit on a PR branch even when the --no-ff merge is TREESAME to main (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(work, { "reports/TJ-210.md": "original content\n" }, "chore: seed file");

    // Cut PR branch, AI makes an edit, human reverts it back to original content
    await git(work, ["checkout", "-b", "draft/TJ-210"]);
    await commitAndPush(
      work,
      { "reports/TJ-210.md": "ai unwanted change\n" },
      "Draft: TJ-210",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-210",
      "draft/TJ-210",
    );
    const revertSha = await commitAndPush(
      work,
      { "reports/TJ-210.md": "original content\n" },
      "Revert AI edit on PR branch",
      undefined,
      "draft/TJ-210",
    );

    // Advance main on an unrelated file before merging with --no-ff so the
    // merge commit is TREESAME to its first parent for reports/TJ-210.md.
    await git(work, ["checkout", "main"]);
    await commitAndPush(work, { "unrelated.txt": "bump\n" }, "Unrelated commit on main");
    await git(work, [
      "merge",
      "--no-ff",
      "draft/TJ-210",
      "-m",
      "Merge pull request #210 from o/draft/TJ-210",
    ]);
    await git(work, ["push", "origin", "main"]);

    const candidates = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.identifier).toBe("TJ-210");
    expect(candidates[0]?.files[0]?.latestSha).toBe(revertSha);
    expect(candidates[0]?.files[0]?.diff).toContain("-ai unwanted change");
    expect(candidates[0]?.files[0]?.diff).toContain("+original content");
  });

  it("refuses to overwrite manual commits on an existing remote learn branch even when no PR is open (Low)", async () => {
    const { origin, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-211.md": "draft\n" },
      "Draft: TJ-211",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-211",
    );
    await commitAndPush(work, { "reports/TJ-211.md": "edited\n" }, "Human edit TJ-211");

    // Simulate a closed learn PR whose branch still exists on origin with a
    // manual reviewer commit, while findOpenPrByBranch returns undefined.
    await git(work, ["checkout", "-b", "learn/TJ-211"]);
    const manualSha = await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Manual commit on closed PR branch\n" },
      "Reviewer manual edit on closed branch",
      undefined,
      "learn/TJ-211",
    );
    await git(work, ["checkout", "main"]);

    const host = makeHost([]); // No open PRs
    const agent: Agent = { run: vi.fn() };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("skipped");
    expect(res.items[0]?.summary).toContain("deferred:");
    expect(res.items[0]?.summary).toContain("manual commits");
    expect(agent.run).not.toHaveBeenCalled();
    expect(host.opened).toHaveLength(0);

    const remoteTip = await git(origin, ["rev-parse", "refs/heads/learn/TJ-211"]);
    expect(remoteTip).toBe(manualSha);
  });

  it("refreshes and opens a new PR when a stale remote learn branch tip matches a merged PR headSha (Low)", async () => {
    const { origin, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-212.md": "draft\n" },
      "Draft: TJ-212",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-212",
    );
    await commitAndPush(work, { "reports/TJ-212.md": "edited 1\n" }, "Human edit 1");

    // Stale remote branch from an earlier learn PR that received a reviewer
    // wording fix and was squash-merged (so its tip is NOT an ancestor of main).
    await git(work, ["checkout", "-b", "learn/TJ-212"]);
    await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Old rule\n" },
      "learn: improve factory instructions from TJ-212",
      "Ghostrail-Pass: learn\nGhostrail-Item: TJ-212\nInputs-SHA: v1:old",
      "learn/TJ-212",
    );
    const mergedTipSha = await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Old rule wording fix\n" },
      "Reviewer wording fix before squash-merge",
      undefined,
      "learn/TJ-212",
    );
    await git(work, ["checkout", "main"]);

    // Subsequent human edit produces a new key.
    await commitAndPush(work, { "reports/TJ-212.md": "edited 2\n" }, "Human edit 2");

    const host = makeHost([
      {
        number: 95,
        state: "merged",
        headBranch: "learn/TJ-212",
        headSha: mergedTipSha,
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:old -->",
      },
    ]);
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "reference/rules.md"),
          "# Rules\n\n- New rule from edit 2\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Added rule from edit 2" };
      }),
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(),
      },
      makeConfig(),
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.state).toBe("learned");
    expect(host.opened).toHaveLength(1);
    const newRemoteTip = await git(origin, ["rev-parse", "refs/heads/learn/TJ-212"]);
    expect(newRemoteTip).not.toBe(mergedTipSha);
  });

  it("re-evaluates and proposes a deferred key once an open learn PR with manual commits is merged (Medium)", async () => {
    const { root, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-213.md": "draft\n" },
      "Draft: TJ-213",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-213",
    );
    await commitAndPush(work, { "reports/TJ-213.md": "edited 1\n" }, "Human edit 1");

    // Open learn PR #96 with a manual reviewer wording commit at its tip
    await git(work, ["checkout", "-b", "learn/TJ-213"]);
    await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Old rule\n" },
      "learn: improve factory instructions from TJ-213",
      "Ghostrail-Pass: learn\nGhostrail-Item: TJ-213\nInputs-SHA: v1:k0",
      "learn/TJ-213",
    );
    const prTipSha = await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Reviewer wording tweak\n" },
      "Reviewer wording fix",
      undefined,
      "learn/TJ-213",
    );
    await git(work, ["checkout", "main"]);

    // New human edit produces key K1 while PR #96 is still open
    await commitAndPush(work, { "reports/TJ-213.md": "edited 2\n" }, "Human edit 2");

    const prList: BranchPrSummary[] = [
      {
        number: 96,
        state: "open",
        headBranch: "learn/TJ-213",
        headSha: prTipSha,
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:k0 -->",
      },
    ];
    const opened: PrSpec[] = [];
    const host: GitHost = {
      openPr: vi.fn(async (spec: PrSpec) => {
        opened.push(spec);
        return { number: 97, url: "https://github.com/o/r/pull/97" };
      }),
      editPrBody: vi.fn(async () => {}),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async (branch: string) => {
        const found = prList.find((p) => p.headBranch === branch && p.state === "open");
        return found === undefined
          ? undefined
          : {
              number: found.number,
              url: `https://github.com/o/r/pull/${found.number}`,
              headBranch: found.headBranch,
            };
      }),
      listPrsByBranch: vi.fn(async (branch: string) =>
        prList.filter((p) => p.headBranch === branch),
      ),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const store = new FileLearnStateStore(join(root, "learn-state.json"));
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "reference/rules.md"),
          "# Rules\n\n- Rule for K1\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Proposed K1 after merge" };
      }),
    };

    const deps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host,
      baseBranch: "main",
      lock: makeLock(),
      learnState: store,
    };

    // Tick 1: PR #96 is open with manual commit -> K1 is deferred (NOT terminally blocked)
    const tick1 = await learnTick(deps, makeConfig());
    expect(tick1.items).toHaveLength(1);
    expect(tick1.items[0]?.state).toBe("skipped");
    expect(tick1.items[0]?.summary).toContain("deferred:");
    expect(agent.run).not.toHaveBeenCalled();
    expect(await store.get(tick1.items[0]?.key ?? "")).toBeUndefined();

    // Reviewer merges PR #96 (with branch auto-delete off)
    const openPr = prList[0];
    if (openPr !== undefined) {
      prList[0] = { ...openPr, state: "merged" };
    }

    // Tick 2: same key K1 is now evaluated, pushed, and opened as PR #97
    const tick2 = await learnTick(deps, makeConfig());
    expect(tick2.items).toHaveLength(1);
    expect(tick2.items[0]?.state).toBe("learned");
    expect(opened).toHaveLength(1);
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("includes both edits via filtered mode when two sibling human branches edit the same file after baseline (Medium)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-214.md": "section 1\n\n\n\nsection 2\n" },
      "Draft: TJ-214",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-214",
    );
    const baselineSha = await git(work, ["rev-parse", "HEAD"]);

    // Sibling branch X edits section 1
    await git(work, ["checkout", "-b", "human-x", baselineSha]);
    await commitAndPush(
      work,
      { "reports/TJ-214.md": "section 1 human X edit\n\n\n\nsection 2\n" },
      "Human X edit on section 1",
      undefined,
      "human-x",
    );

    // Sibling branch Y edits section 2 from the same baseline
    await git(work, ["checkout", "-b", "human-y", baselineSha]);
    await commitAndPush(
      work,
      { "reports/TJ-214.md": "section 1\n\n\n\nsection 2 human Y edit\n" },
      "Human Y edit on section 2",
      undefined,
      "human-y",
    );

    // Merge both sibling branches into main with --no-ff
    await git(work, ["checkout", "main"]);
    await git(work, [
      "merge",
      "--no-ff",
      "human-x",
      "-m",
      "Merge pull request #214 from o/human-x",
    ]);
    await git(work, [
      "merge",
      "--no-ff",
      "human-y",
      "-m",
      "Merge pull request #215 from o/human-y",
    ]);
    await git(work, ["push", "origin", "main"]);

    const candidates = await discoverLearnCandidates({
      repoPath: work,
      ref: "origin/main",
      lookbackDays: 90,
      targets: ["reference/rules.md"],
      includePaths: ["reports/**"],
      branchPrefix: "learn",
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.identifier).toBe("TJ-214");
    expect(candidates[0]?.files[0]?.mode).toBe("filtered");
    expect(candidates[0]?.files[0]?.diff).toContain("section 1 human X edit");
    expect(candidates[0]?.files[0]?.diff).toContain("section 2 human Y edit");
  });

  it("commits gate formatter rewrites inside targets and emits pr_opened when refreshing an open learn PR (Low)", async () => {
    const { origin, work } = await setupRepoWithRemote();
    await commitAndPush(
      work,
      { "reports/TJ-215.md": "draft\n" },
      "Draft: TJ-215",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-215",
    );
    await commitAndPush(work, { "reports/TJ-215.md": "edited\n" }, "Human edit TJ-215");

    // Existing open learn PR #98 with a clean Ghostrail learn commit
    await git(work, ["checkout", "-b", "learn/TJ-215"]);
    await commitAndPush(
      work,
      { "reference/rules.md": "# Rules\n\n- Old rule\n" },
      "learn: improve factory instructions from TJ-215",
      "Ghostrail-Pass: learn\nGhostrail-Item: TJ-215\nInputs-SHA: v1:old",
      "learn/TJ-215",
    );
    await git(work, ["checkout", "main"]);

    const host = makeHost([
      {
        number: 98,
        state: "open",
        headBranch: "learn/TJ-215",
        url: "https://github.com/o/r/pull/98",
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:old -->",
      },
    ]);
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "reference/rules.md"),
          "# Rules\n\n- Agent line\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Added agent line" };
      }),
    };
    const gate = {
      run: vi.fn(async (ctx: { workspace: { ref: string } }) => {
        // Simulate a formatter/linter gate rewriting the target file in place.
        await writeFile(
          join(ctx.workspace.ref, "reference/rules.md"),
          "# Rules\n\n- Agent line\n- Formatted by gate\n",
          "utf8",
        );
        return {
          passed: true,
          steps: [{ name: "format", exitCode: 0, durationMs: 5 }],
        };
      }),
    };
    const emitted: Array<{ type: string; prNumber?: number; prUrl?: string }> = [];
    const events = {
      emit: async (event: { type: string; prNumber?: number; prUrl?: string }) => {
        emitted.push(event);
      },
    };

    const res = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        gate,
        events,
        baseBranch: "main",
        lock: makeLock(),
      },
      { ...makeConfig({ runGate: true }), gateCommands: ["format"] },
    );

    expect(res.items[0]?.state).toBe("learned");
    expect(res.items[0]?.prNumber).toBe(98);
    expect(
      emitted.some(
        (e) =>
          e.type === "pr_opened" &&
          e.prNumber === 98 &&
          e.prUrl === "https://github.com/o/r/pull/98",
      ),
    ).toBe(true);

    // The pushed commit on origin/learn/TJ-215 must include the gate's rewrite.
    const pushedBlob = await git(origin, ["show", "refs/heads/learn/TJ-215:reference/rules.md"]);
    expect(pushedBlob).toContain("Formatted by gate");
  });
});

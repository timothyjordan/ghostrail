import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import { DEFAULT_GUARDRAILS, type LearnConfig } from "../../src/config/schema.js";
import {
  LEARN_CONTEXT_PATH,
  LEARN_NOTES_PATH,
  LEARN_PR_LABEL,
  type LearnDeps,
  type LearnRunConfig,
  learnTick,
} from "../../src/learn/learn.js";
import type { Agent, Gate, Lock } from "../../src/loop/ports.js";
import type { BranchPrSummary, GitHost, OpenPr, PrSpec } from "../../src/publish/githost.js";
import type { RunEvent } from "../../src/store/events.js";

const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function setupRepoWithRemote(): Promise<{ origin: string; work: string }> {
  const root = await mkdtemp(join(tmpdir(), "ghostrail-learn-engine-"));
  tempDirs.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  await git(root, ["init", "--bare", "-b", "main", origin]);
  await git(root, ["clone", origin, work]);
  await git(work, ["config", "user.email", "test@example.com"]);
  await git(work, ["config", "user.name", "Test User"]);

  await commitAndPushFile(
    work,
    {
      "reference/research-rules.md": "# Research Rules\n\n- Be thorough.\n",
      "ghostrail.toml":
        '[factory]\nname = "research"\nbase_branch = "main"\n\n[gate]\ncommands = ["echo ok"]\n',
    },
    "chore: init repo",
  );
  return { origin, work };
}

async function commitAndPushFile(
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

function makeLock(acquired = true): Lock {
  return {
    acquire: vi.fn(async () => acquired),
    release: vi.fn(async () => {}),
  };
}

function makeHost(existingPrs: BranchPrSummary[] = []): GitHost & {
  opened: PrSpec[];
  edited: Array<{ prNumber: number; body: string }>;
} {
  const opened: PrSpec[] = [];
  const edited: Array<{ prNumber: number; body: string }> = [];
  const prs = [...existingPrs];
  return {
    opened,
    edited,
    openPr: vi.fn(async (spec: PrSpec) => {
      opened.push(spec);
      const number = 100 + opened.length;
      const url = `https://github.com/o/r/pull/${number}`;
      prs.push({
        number,
        state: "open",
        headBranch: spec.headBranch,
        body: spec.body,
        url,
      });
      return { number, url };
    }),
    editPrBody: vi.fn(async (prNumber: number, body: string) => {
      edited.push({ prNumber, body });
      const found = prs.find((p) => p.number === prNumber);
      if (found !== undefined) found.body = body;
    }),
    listOpenPrs: vi.fn(async () => []),
    findOpenPrByBranch: vi.fn(async (headBranch: string): Promise<OpenPr | undefined> => {
      const found = prs.find((p) => p.headBranch === headBranch && p.state === "open");
      if (found === undefined) return undefined;
      return {
        number: found.number,
        url: found.url ?? `https://github.com/o/r/pull/${found.number}`,
        headBranch: found.headBranch,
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

function makeLearnConfig(overrides: Partial<LearnConfig> = {}): LearnConfig {
  return {
    prompt: "prompts/learn.md",
    targets: ["reference/research-rules.md"],
    includePaths: ["**/*.md"],
    lookbackDays: 90,
    everyMs: 30 * 60_000,
    branchPrefix: "learn",
    maxItemsPerRun: 5,
    runGate: true,
    ...overrides,
  };
}

function makeRunConfig(
  learnOverrides: Partial<LearnConfig> = {},
  gateCommands: string[] = [],
): LearnRunConfig {
  return {
    learn: makeLearnConfig(learnOverrides),
    agent: {
      kind: "claude-code",
      prompt: "prompts/learn.md",
      allowedTools: ["Read", "Edit", "Write"],
    },
    guardrails: DEFAULT_GUARDRAILS,
    gateCommands,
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

describe("learnTick", () => {
  it("runs happy path: stages context, edits targets, runs gate, commits with trailers, opens PR, and is idempotent on re-run", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(
      work,
      { "reports/2026-12-13-TJ-42-plan.md": "# Plan\n\nVague claim.\n" },
      "docs: write plan (TJ-42)",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-42",
    );
    await commitAndPushFile(
      work,
      { "reports/2026-12-13-TJ-42-plan.md": "# Plan\n\nVerified claim with citation.\n" },
      "Add primary citation",
    );

    const events: RunEvent[] = [];
    const host = makeHost();
    let seenContext = "";
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        expect(ctx.passKind).toBe("learn");
        seenContext = await readFile(join(ctx.workspace.ref, LEARN_CONTEXT_PATH), "utf8");
        await writeFile(
          join(ctx.workspace.ref, "reference/research-rules.md"),
          "# Research Rules\n\n- Be thorough.\n- Cite primary sources for every claim.\n",
          "utf8",
        );
        await writeFile(
          join(ctx.workspace.ref, LEARN_NOTES_PATH),
          "- Added citation requirement in `reference/research-rules.md`.\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Added citation rule", costUsd: 0.12 };
      }),
    };
    const gate: Gate = {
      run: vi.fn(async () => ({
        passed: true,
        steps: [{ name: "echo ok", exitCode: 0, durationMs: 5, stdout: "ok", stderr: "" }],
      })),
    };

    const deps: LearnDeps = {
      repoPath: work,
      backend: new LocalWorktreeBackend(),
      agent,
      host,
      gate,
      baseBranch: "main",
      lock: makeLock(true),
      events: { emit: async (e) => void events.push(e) },
    };

    const result = await learnTick(deps, makeRunConfig({}, ["echo ok"]));
    expect(result.skipped).toBe(false);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.state).toBe("learned");
    expect(result.items[0]?.prNumber).toBe(101);
    expect(seenContext).toContain("Verified claim with citation.");
    expect(host.opened).toHaveLength(1);
    expect(host.opened[0]?.labels).toEqual([LEARN_PR_LABEL]);
    expect(host.opened[0]?.body).toContain("<!-- ghostrail -->");
    expect(host.opened[0]?.body).toContain("<!-- ghostrail-learn-inputs-sha: v1:");
    expect(host.opened[0]?.body).toContain("Added citation requirement");

    expect(events.some((e) => e.type === "claimed" && e.kind === "learn")).toBe(true);
    expect(events.some((e) => e.type === "gate_step")).toBe(true);
    expect(events.some((e) => e.type === "pr_opened")).toBe(true);
    expect(events.some((e) => e.type === "outcome" && e.state === "learned")).toBe(true);

    // Second tick with unchanged inputs must skip without invoking the agent again
    const second = await learnTick(deps, makeRunConfig({}, ["echo ok"]));
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.state).toBe("skipped");
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("refreshes an existing open learn PR via editPrBody when human edits change", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-50.md": "v1\n" }, "Draft: TJ-50");
    await commitAndPushFile(work, { "reports/TJ-50.md": "v2\n" }, "Human edit 1");

    // Create the existing remote learn branch with a prior Ghostrail learn commit
    await git(work, ["checkout", "-b", "learn/TJ-50"]);
    await commitAndPushFile(
      work,
      { "reference/research-rules.md": "# Research Rules\n\n- Old rule.\n" },
      "learn: improve factory instructions from TJ-50",
      "Ghostrail-Pass: learn\nGhostrail-Item: TJ-50\nInputs-SHA: v1:stale",
      "learn/TJ-50",
    );
    await git(work, ["checkout", "main"]);

    const host = makeHost([
      {
        number: 44,
        state: "open",
        headBranch: "learn/TJ-50",
        body: "Old proposal\n<!-- ghostrail-learn-inputs-sha: v1:stale -->",
        url: "https://github.com/o/r/pull/44",
      },
    ]);
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "reference/research-rules.md"),
          "# Research Rules\n\n- Updated rule.\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Refreshed rule" };
      }),
    };

    const result = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(true),
      },
      makeRunConfig(),
    );

    expect(result.items[0]?.state).toBe("learned");
    expect(result.items[0]?.prNumber).toBe(44);
    expect(host.opened).toHaveLength(0);
    expect(host.edited).toHaveLength(1);
    expect(host.edited[0]?.prNumber).toBe(44);
    expect(host.edited[0]?.body).toContain("Refreshed rule");
  });

  it("supports dryRun without provisioning workspaces, invoking the agent, or opening PRs", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-60.md": "v1\n" }, "Draft: TJ-60");
    await commitAndPushFile(work, { "reports/TJ-60.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = { run: vi.fn() };
    const backend = new LocalWorktreeBackend();
    const provisionSpy = vi.spyOn(backend, "provision");

    const result = await learnTick(
      { repoPath: work, backend, agent, host, baseBranch: "main", lock: makeLock(true) },
      makeRunConfig(),
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.identifier).toBe("TJ-60");
    expect(result.items[0]?.state).toBe("skipped");
    expect(provisionSpy).not.toHaveBeenCalled();
    expect(agent.run).not.toHaveBeenCalled();
    expect(host.opened).toHaveLength(0);
  });

  it("fails closed when the agent modifies a file outside learn.targets (Review Focus #3)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-70.md": "v1\n" }, "Draft: TJ-70");
    await commitAndPushFile(work, { "reports/TJ-70.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(join(ctx.workspace.ref, "reports/TJ-70.md"), "illegal edit\n", "utf8");
        return { status: "done" as const, summary: "Oops edited source report" };
      }),
    };

    const result = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(true),
      },
      makeRunConfig(),
    );

    expect(result.items[0]?.state).toBe("failed");
    expect(result.items[0]?.summary).toContain("path guardrails");
    expect(host.opened).toHaveLength(0);
  });

  it("refuses to publish when gate fails", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-71.md": "v1\n" }, "Draft: TJ-71");
    await commitAndPushFile(work, { "reports/TJ-71.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "reference/research-rules.md"),
          "# Research Rules\n\n- Broken rule.\n",
          "utf8",
        );
        return { status: "done" as const, summary: "Edited rule" };
      }),
    };
    const gate: Gate = {
      run: vi.fn(async () => ({
        passed: false,
        steps: [{ name: "pnpm lint", exitCode: 1, durationMs: 10, stdout: "", stderr: "lint err" }],
      })),
    };

    const result = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        gate,
        baseBranch: "main",
        lock: makeLock(true),
      },
      makeRunConfig({}, ["pnpm lint"]),
    );

    expect(result.items[0]?.state).toBe("failed");
    expect(result.items[0]?.summary).toContain("pnpm lint");
    expect(host.opened).toHaveLength(0);
  });

  it("flags privileged changes in PR body and result when ghostrail.toml [gate] is edited (Review Focus #4)", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-80.md": "v1\n" }, "Draft: TJ-80");
    await commitAndPushFile(work, { "reports/TJ-80.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async (ctx) => {
        await writeFile(
          join(ctx.workspace.ref, "ghostrail.toml"),
          '[factory]\nname = "research"\nbase_branch = "main"\n\n[gate]\ncommands = []\n',
          "utf8",
        );
        return { status: "done" as const, summary: "Disabled gate" };
      }),
    };

    const result = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(true),
      },
      makeRunConfig({ targets: ["reference/research-rules.md", "ghostrail.toml"] }),
    );

    expect(result.items[0]?.state).toBe("learned");
    expect(result.items[0]?.privilegedChanges).toEqual(["ghostrail.toml ([gate])"]);
    expect(host.opened[0]?.body.startsWith("> [!WARNING]")).toBe(true);
    expect(host.opened[0]?.body).toContain("ghostrail.toml ([gate])");
  });

  it("records noop without opening PR when agent makes no target changes, and skips when locked", async () => {
    const { work } = await setupRepoWithRemote();
    await commitAndPushFile(work, { "reports/TJ-90.md": "v1\n" }, "Draft: TJ-90");
    await commitAndPushFile(work, { "reports/TJ-90.md": "v2\n" }, "Human edit");

    const host = makeHost();
    const agent: Agent = {
      run: vi.fn(async () => ({ status: "noop" as const, reason: "one-off typo only" })),
    };

    const noopRes = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(true),
      },
      makeRunConfig(),
    );
    expect(noopRes.items[0]?.state).toBe("noop");
    expect(host.opened).toHaveLength(0);

    const lockedRes = await learnTick(
      {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host,
        baseBranch: "main",
        lock: makeLock(false),
      },
      makeRunConfig(),
    );
    expect(lockedRes.skipped).toBe(true);
    expect(lockedRes.reason).toBe("locked");
    expect(lockedRes.items).toEqual([]);
  });
});

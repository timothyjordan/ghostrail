import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { GhostrailConfig, LearnConfig } from "../../src/config/index.js";
import { DEFAULT_GUARDRAILS } from "../../src/config/schema.js";
import {
  type BuildContext,
  buildLearnDeps,
  buildLoopDeps,
  buildRespondDeps,
} from "../../src/factory/build.js";
import {
  LEARN_NOTES_PATH,
  type LearnDeps,
  type LearnRunConfig,
  learnTick,
} from "../../src/learn/learn.js";
import type { Agent, Lock } from "../../src/loop/ports.js";
import type { BranchPrSummary, GitHost, OpenPr, PrSpec } from "../../src/publish/githost.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

const lock: Lock = { acquire: async () => true, release: async () => {} };

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function setupRepoWithRemote(): Promise<{ origin: string; work: string }> {
  const root = await mkdtemp(join(tmpdir(), "ghostrail-signoff-wiring-"));
  tempDirs.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  await git(root, ["init", "--bare", "-b", "main", origin]);
  await git(root, ["clone", origin, work]);
  await git(work, ["config", "user.email", "bot@example.com"]);
  await git(work, ["config", "user.name", "Ghostrail Bot"]);

  await commitAndPushFile(
    work,
    {
      "reference/rules.md": "# Rules\n",
      "ghostrail.toml": '[factory]\nname = "demo"\nbase_branch = "main"\n',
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

function makeLearnConfig(overrides: Partial<LearnConfig> = {}): LearnConfig {
  return {
    prompt: "prompts/learn.md",
    targets: ["reference/**"],
    branchPrefix: "learn",
    lookbackDays: 30,
    maxItemsPerRun: 5,
    runGate: false,
    ...overrides,
  };
}

function makeConfig(signoff?: boolean): GhostrailConfig {
  return {
    factory: { name: "demo", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: ["factory"] } },
    agent: { kind: "claude-code", prompt: "prompts/fix.md", allowedTools: ["Read"] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: { ...DEFAULT_GUARDRAILS },
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "feat",
      ...(signoff === undefined ? {} : { signoff }),
    },
    learn: makeLearnConfig(),
    artifacts: [],
  };
}

function makeFakeHost(): GitHost {
  const prs: BranchPrSummary[] = [];
  return {
    openPr: vi.fn(async (spec: PrSpec) => {
      const number = 200 + prs.length + 1;
      const url = `https://github.com/o/r/pull/${number}`;
      prs.push({ number, state: "open", headBranch: spec.headBranch, body: spec.body, url });
      return { number, url };
    }),
    listOpenPrs: vi.fn(async () => []),
    findOpenPrByBranch: vi.fn(async (headBranch: string): Promise<OpenPr | undefined> => {
      const found = prs.find((p) => p.headBranch === headBranch && p.state === "open");
      return found === undefined
        ? undefined
        : { number: found.number, url: found.url ?? "", headBranch: found.headBranch };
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

describe("factory builder signoff wiring", () => {
  it("forwards output.signoff into buildRespondDeps", () => {
    const ctx: BuildContext = {
      repoPath: "/repo",
      stateDir: "/state/demo",
      linearApiKey: "linear-key-123456",
      lock,
    };

    expect(buildRespondDeps(makeConfig(true), ctx).config.signoff).toBe(true);
    expect(buildRespondDeps(makeConfig(false), ctx).config.signoff).toBe(false);
    expect(buildRespondDeps(makeConfig(undefined), ctx).config.signoff).toBe(false);
  });

  it("forwards output.signoff into buildLearnDeps", () => {
    const ctx: BuildContext = {
      repoPath: "/repo",
      stateDir: "/state/demo",
      linearApiKey: "linear-key-123456",
      lock,
    };

    expect(buildLearnDeps(makeConfig(true), ctx).config.signoff).toBe(true);
    expect(buildLearnDeps(makeConfig(false), ctx).config.signoff).toBe(false);
    expect(buildLearnDeps(makeConfig(undefined), ctx).config.signoff).toBe(false);
  });

  it("forwards output.signoff into buildLoopDeps publisher commits", async () => {
    for (const signoff of [true, false, undefined] as const) {
      const { origin, work } = await setupRepoWithRemote();
      const stateDir = await mkdtemp(join(tmpdir(), "ghostrail-signoff-state-"));
      tempDirs.push(stateDir);

      const deps = buildLoopDeps(makeConfig(signoff), {
        repoPath: work,
        stateDir,
        linearApiKey: "linear-key-123456",
        lock,
        ghRunner: async () => ({
          exitCode: 0,
          stdout: "https://github.com/o/r/pull/55\n",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        }),
      });

      const branch = `ghostrail/tj-2311-${String(signoff)}`;
      const ws = await deps.backend.provision({
        repoPath: work,
        baseBranch: "main",
        branch,
      });
      try {
        await writeFile(join(ws.ref, "output.txt"), `signoff=${String(signoff)}\n`);
        await deps.publisher.openPullRequest(
          { id: "TJ-2311", title: "Verify signoff wiring" },
          ws,
          "Summary",
        );
        const msg = await git(origin, ["log", "-1", "--format=%B", branch]);
        if (signoff === true) {
          expect(msg).toContain("Signed-off-by: Ghostrail Bot <bot@example.com>");
        } else {
          expect(msg).not.toContain("Signed-off-by:");
        }
      } finally {
        await deps.backend.teardown(ws);
      }
    }
  });
});

describe("learnTick signoff option", () => {
  it("adds Signed-off-by trailer to learn commits when signoff is true and omits it when false or omitted", async () => {
    for (const signoff of [true, false, undefined] as const) {
      const { origin, work } = await setupRepoWithRemote();
      await commitAndPushFile(
        work,
        { "reports/TJ-2311.md": "initial\n" },
        "feat: draft report (TJ-2311)",
        "Ghostrail-Pass: run\nGhostrail-Item: TJ-2311",
      );
      await commitAndPushFile(
        work,
        { "reports/TJ-2311.md": "human improved\n" },
        "docs: refine report",
      );

      const agent: Agent = {
        run: vi.fn(async ({ workspace }) => {
          await writeFile(join(workspace.ref, "reference/rules.md"), "# Rules\n\n- Improved.\n");
          await mkdir(dirname(join(workspace.ref, LEARN_NOTES_PATH)), { recursive: true });
          await writeFile(join(workspace.ref, LEARN_NOTES_PATH), "- Updated rules.\n");
          return { status: "done" as const, summary: "Updated rules." };
        }),
      };

      const deps: LearnDeps = {
        repoPath: work,
        backend: new LocalWorktreeBackend(),
        agent,
        host: makeFakeHost(),
        baseBranch: "main",
        lock,
      };
      const cfg: LearnRunConfig = {
        learn: makeLearnConfig(),
        agent: { kind: "claude-code", prompt: "prompts/learn.md", allowedTools: [] },
        guardrails: { ...DEFAULT_GUARDRAILS },
        gateCommands: [],
        sourceKind: "linear",
        ignoredAuthors: [],
        ...(signoff === undefined ? {} : { signoff }),
      };

      const res = await learnTick(deps, cfg);
      expect(res.items[0]?.state).toBe("learned");
      const branch = res.items[0]?.branch;
      expect(branch).toBeDefined();
      const msg = await git(origin, ["log", "-1", "--format=%B", branch as string]);
      expect(msg).toContain("Ghostrail-Pass: learn");
      if (signoff === true) {
        expect(msg).toContain("Signed-off-by: Ghostrail Bot <bot@example.com>");
      } else {
        expect(msg).not.toContain("Signed-off-by:");
      }
    }
  });
});

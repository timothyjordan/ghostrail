import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeWorkspaceFile } from "../../src/backend/fs.js";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { spawnCollect } from "../../src/backend/proc.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { CommandGate } from "../../src/gate/gate.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import type { AgentContext } from "../../src/loop/ports.js";
import { type GitHost, GitHubPublisher, type PrSpec } from "../../src/publish/index.js";
import { FileStore } from "../../src/store/index.js";

async function run(command: string[]): Promise<void> {
  const result = await spawnCollect(command);
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")}: ${result.stderr.trim()}`);
}

function config(): GhostrailConfig {
  return {
    factory: { name: "e2e", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "prompts/fix-bug.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    // A real gate that passes only because the agent created the file.
    gate: { commands: ["test -f NEWFILE.txt"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 30_000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 30_000,
      concurrency: 1,
    },
    output: {
      openPr: true,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

// End-to-end: the assembled loop over a REAL backend, gate, publisher (to a real
// bare remote), and store. Only the tracker (Linear) and the agent (claude) are
// faked, since those need live credentials; everything else runs for real.
describe("end-to-end tick", () => {
  let bare: string;
  let work: string;
  let storeDir: string;

  beforeAll(async () => {
    bare = await mkdtemp(join(tmpdir(), "ghostrail-e2e-bare-"));
    work = await mkdtemp(join(tmpdir(), "ghostrail-e2e-work-"));
    storeDir = await mkdtemp(join(tmpdir(), "ghostrail-e2e-store-"));
    await run(["git", "init", "-q", "--bare", "-b", "main", bare]);
    await run(["git", "clone", "-q", bare, work]);
    await run(["git", "-C", work, "config", "user.email", "e2e@ghostrail.dev"]);
    await run(["git", "-C", work, "config", "user.name", "Ghostrail E2E"]);
    await run(["sh", "-c", `printf 'base' > ${JSON.stringify(join(work, "BASE.txt"))}`]);
    await run(["git", "-C", work, "add", "-A"]);
    await run(["git", "-C", work, "commit", "-q", "-m", "init"]);
    await run(["git", "-C", work, "push", "-q", "origin", "main"]);
  }, 20_000);

  afterAll(async () => {
    for (const dir of [bare, work, storeDir]) await rm(dir, { recursive: true, force: true });
  });

  it("claims, isolates, runs the agent, gates, pushes, opens a PR, and records the run", async () => {
    let captured: PrSpec | undefined;
    const host: GitHost = {
      openPr: vi.fn(async (spec: PrSpec) => {
        captured = spec;
        return { number: 12, url: "https://github.com/o/r/pull/12" };
      }),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const backend = new LocalWorktreeBackend();
    const store = new FileStore(storeDir);
    const reset = vi.fn(async () => {});
    const deps: LoopDeps = {
      repoPath: work,
      source: {
        listEligible: async () => [{ id: "TJ-1", title: "add a file" }],
        claim: async () => true,
        comment: async () => {},
        reassignToHuman: async () => {},
        listComments: async () => [],
        reset,
      },
      backend,
      // The agent only writes files, then reports done.
      agent: {
        run: async (ctx: AgentContext) => {
          await writeWorkspaceFile(
            ctx.backend,
            ctx.workspace,
            "NEWFILE.txt",
            "made by the factory\n",
          );
          return { status: "done", summary: "added NEWFILE.txt" };
        },
      },
      gate: new CommandGate(),
      publisher: new GitHubPublisher(backend, host, { baseBranch: "main" }),
      lock: { acquire: async () => true, release: async () => {} },
      events: store,
    };

    const result = await runTick(deps, config());

    // The run reached a green outcome and opened a PR; nothing was reset.
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.state).toBe("done");
    expect(result.results[0]?.prUrl).toBe("https://github.com/o/r/pull/12");
    expect(reset).not.toHaveBeenCalled();

    // The PR was opened against the branch the loop provisioned.
    const branch = captured?.headBranch ?? "";
    expect(branch).toMatch(/^ghostrail\/tj-1/);

    // The agent's file was really committed and pushed to the remote.
    const onRemote = await spawnCollect(["git", "-C", bare, "rev-parse", "--verify", branch]);
    expect(onRemote.exitCode).toBe(0);
    const show = await spawnCollect(["git", "-C", bare, "show", `${branch}:NEWFILE.txt`]);
    expect(show.stdout).toContain("made by the factory");

    // The store recorded the run as done, with the PR number.
    const rows = await store.listRuns();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("done");
    expect(rows[0]?.prNumber).toBe(12);
  }, 30_000);
});

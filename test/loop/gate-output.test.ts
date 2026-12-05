import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import { REDACTION } from "../../src/secrets/redact.js";
import { type RunEvent, foldRun } from "../../src/store/events.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: ["pnpm lint"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: {
      openPr: false,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
  };
}

const fakeBackend: Backend = {
  kind: "fake",
  provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
    id: "w",
    backend: "fake",
    ref: "/w",
    branch: spec.branch,
  }),
  exec: async () => ok,
  stream: async () => ok,
  teardown: async () => {},
};

describe("runTick gate failure output surfacing (TJ-1574)", () => {
  it("records failing gate output on run rows and posts redacted output to the tracker", async () => {
    const secret = "lin_api_top_secret_token_999";
    const events: RunEvent[] = [];
    const comments: string[] = [];
    let receivedSecrets: readonly string[] | undefined;

    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1574", title: "Capture gate output" }],
        claim: async () => true,
        comment: async (_item, body) => {
          comments.push(body);
        },
        listComments: async () => [],
        reassignToHuman: async () => {},
        reset: async () => {},
      },
      backend: fakeBackend,
      agent: { run: async () => ({ status: "done", summary: "made change" }) },
      gate: {
        run: async (ctx) => {
          receivedSecrets = ctx.secrets;
          return {
            passed: false,
            steps: [
              {
                name: "pnpm lint",
                exitCode: 1,
                durationMs: 42,
                stdout: `src/a.ts:1:1 lint error with ${secret}`,
                stderr: "biome exited 1",
              },
            ],
          };
        },
      },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      events: { emit: async (e) => void events.push(e) },
      secrets: [secret],
    };

    const tick = await runTick(deps, makeConfig());
    expect(tick.results[0]?.state).toBe("failed");
    expect(tick.results[0]?.error).toBe('gate failed at step "pnpm lint"');
    expect(receivedSecrets).toEqual([secret]);

    // Tracker comment includes the step name and redacted output.
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain('gate failed at step "pnpm lint"');
    expect(comments[0]).toContain("src/a.ts:1:1 lint error");
    expect(comments[0]).toContain("biome exited 1");
    expect(comments[0]).toContain(REDACTION);
    expect(comments[0]).not.toContain(secret);

    // Folded run row preserves redacted stdout and stderr on the failing step.
    const runId = events[0]?.runId ?? "";
    const row = foldRun(runId, events);
    expect(row.gate).toHaveLength(1);
    expect(row.gate[0]?.stdout).toBe(`src/a.ts:1:1 lint error with ${REDACTION}`);
    expect(row.gate[0]?.stderr).toBe("biome exited 1");
  });

  it("keeps the tracker comment concise when the failing step produced no output", async () => {
    const comments: string[] = [];
    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1574", title: "Silent fail" }],
        claim: async () => true,
        comment: async (_item, body) => {
          comments.push(body);
        },
        listComments: async () => [],
        reassignToHuman: async () => {},
        reset: async () => {},
      },
      backend: fakeBackend,
      agent: { run: async () => ({ status: "done", summary: "made change" }) },
      gate: {
        run: async () => ({
          passed: false,
          steps: [{ name: "pnpm lint", exitCode: 1, durationMs: 10 }],
        }),
      },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
    };

    await runTick(deps, makeConfig());
    expect(comments).toEqual(['gate failed at step "pnpm lint"']);
  });
});

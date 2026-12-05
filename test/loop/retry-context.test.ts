import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import {
  type AgentContext,
  type LoopDeps,
  RETRY_CONTEXT_PATH,
  buildRetryContext,
  renderRetryContext,
  runTick,
} from "../../src/loop/index.js";
import { REDACTION } from "../../src/secrets/redact.js";
import type { RunRow } from "../../src/store/events.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeRow(overrides: Partial<RunRow>): RunRow {
  return {
    schemaVersion: 1,
    runId: "run-1",
    itemId: "TJ-1575",
    gate: [],
    artifacts: [],
    events: 1,
    ...overrides,
  };
}

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
      concurrency: 1,
      maxFailures: 3,
      maxTransientFailures: 3,
      retryBackoffMs: 1000,
      retryBackoffCapMs: 5000,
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

describe("buildRetryContext (TJ-1575)", () => {
  it("returns undefined when there is no history or the latest run did not fail", () => {
    expect(buildRetryContext([])).toBeUndefined();
    expect(
      buildRetryContext([
        makeRow({ runId: "r1", state: "failed", finishedAt: 100 }),
        makeRow({ runId: "r2", state: "done", finishedAt: 200 }),
      ]),
    ).toBeUndefined();
  });

  it("extracts prior failed attempts oldest-first with gate step output and ignores older streaks", () => {
    const rows: RunRow[] = [
      makeRow({
        runId: "old-fail",
        state: "failed",
        error: "ancient failure",
        finishedAt: 100,
      }),
      makeRow({
        runId: "reset-done",
        state: "done",
        finishedAt: 200,
      }),
      makeRow({
        runId: "fail-1",
        state: "failed",
        failureKind: "persistent",
        error: 'gate failed at step "pnpm lint"',
        finishedAt: 300,
        gate: [
          { name: "pnpm typecheck", exitCode: 0, durationMs: 10 },
          {
            name: "pnpm lint",
            exitCode: 1,
            durationMs: 25,
            stdout: "src/foo.ts:2:1 unused variable",
          },
        ],
      }),
      makeRow({
        runId: "fail-2",
        state: "failed",
        failureKind: "persistent",
        error: 'gate failed at step "pnpm test:unit"',
        finishedAt: 400,
        gate: [
          {
            name: "pnpm test:unit",
            exitCode: 1,
            durationMs: 50,
            stderr: "AssertionError: expected 1 to be 2",
          },
        ],
      }),
    ];

    const ctx = buildRetryContext(rows);
    expect(ctx).toEqual({
      attemptNumber: 3,
      priorAttempts: [
        {
          attempt: 1,
          error: 'gate failed at step "pnpm lint"',
          failureKind: "persistent",
          failedStep: {
            name: "pnpm lint",
            exitCode: 1,
            stdout: "src/foo.ts:2:1 unused variable",
          },
        },
        {
          attempt: 2,
          error: 'gate failed at step "pnpm test:unit"',
          failureKind: "persistent",
          failedStep: {
            name: "pnpm test:unit",
            exitCode: 1,
            stderr: "AssertionError: expected 1 to be 2",
          },
        },
      ],
    });
  });
});

describe("renderRetryContext (TJ-1575)", () => {
  it("renders attempt details, failing gate output, and redacts secrets", () => {
    const secret = "sk-secret-value-123456";
    const rendered = renderRetryContext(
      {
        attemptNumber: 2,
        priorAttempts: [
          {
            attempt: 1,
            error: `gate failed at step "pnpm lint" (${secret})`,
            failureKind: "persistent",
            failedStep: {
              name: "pnpm lint",
              exitCode: 1,
              stdout: `found error near ${secret}`,
              stderr: "biome failed",
            },
          },
        ],
      },
      [secret],
    );

    expect(rendered).toContain("## Prior attempt failure (attempt 2)");
    expect(rendered).toContain("### Attempt 1");
    expect(rendered).toContain("`pnpm lint` (exit 1)");
    expect(rendered).toContain(`found error near ${REDACTION}`);
    expect(rendered).toContain("biome failed");
    expect(rendered).not.toContain(secret);
  });
});

describe("runTick retry context wiring (TJ-1575)", () => {
  it("writes .ghostrail/retry.md and passes retryContext to the agent on a retry", async () => {
    const exec = vi.fn(async (_ws: Workspace, _args: readonly string[]) => ok);
    let capturedContext: AgentContext | undefined;
    const run = vi.fn(async (ctx: AgentContext) => {
      capturedContext = ctx;
      return { status: "done" as const, summary: "fixed on retry" };
    });

    const backend: Backend = {
      kind: "fake",
      provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w-1",
        backend: "fake",
        ref: "/w",
        branch: spec.branch,
      }),
      exec,
      stream: async () => ok,
      teardown: async () => {},
    };

    const priorRow = makeRow({
      runId: "prior-1",
      itemId: "TJ-1575",
      state: "failed",
      failureKind: "persistent",
      error: 'gate failed at step "pnpm lint"',
      finishedAt: Date.now() - 60_000,
      gate: [
        {
          name: "pnpm lint",
          exitCode: 1,
          durationMs: 20,
          stdout: "src/a.ts:10:1 formatting mismatch",
        },
      ],
    });

    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1575", title: "Learn from failure" }],
        claim: async () => true,
        comment: async () => {},
        listComments: async () => [],
        reassignToHuman: async () => {},
        reset: async () => {},
      },
      backend,
      agent: { run },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => [priorRow] },
    };

    const tick = await runTick(deps, makeConfig());
    expect(tick.results[0]?.state).toBe("done");

    const retryWriteIndex = exec.mock.calls.findIndex(
      (call) => Array.isArray(call[1]) && call[1].join(" ").includes(RETRY_CONTEXT_PATH),
    );
    expect(retryWriteIndex).toBeGreaterThanOrEqual(0);
    expect(exec.mock.invocationCallOrder[retryWriteIndex]).toBeLessThan(
      run.mock.invocationCallOrder[0] as number,
    );

    expect(capturedContext?.retryContext).toEqual({
      attemptNumber: 2,
      priorAttempts: [
        {
          attempt: 1,
          error: 'gate failed at step "pnpm lint"',
          failureKind: "persistent",
          failedStep: {
            name: "pnpm lint",
            exitCode: 1,
            stdout: "src/a.ts:10:1 formatting mismatch",
          },
        },
      ],
    });
  });

  it("writes no retry file and omits retryContext on a first attempt", async () => {
    const exec = vi.fn(async (_ws: Workspace, _args: readonly string[]) => ok);
    let capturedContext: AgentContext | undefined;

    const backend: Backend = {
      kind: "fake",
      provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w-1",
        backend: "fake",
        ref: "/w",
        branch: spec.branch,
      }),
      exec,
      stream: async () => ok,
      teardown: async () => {},
    };

    const deps: LoopDeps = {
      repoPath: "/repo",
      source: {
        listEligible: async () => [{ id: "TJ-1575", title: "Fresh item" }],
        claim: async () => true,
        comment: async () => {},
        listComments: async () => [],
        reassignToHuman: async () => {},
        reset: async () => {},
      },
      backend,
      agent: {
        run: async (ctx) => {
          capturedContext = ctx;
          return { status: "done", summary: "first try" };
        },
      },
      gate: { run: async () => ({ passed: true, steps: [] }) },
      publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/1" }) },
      lock: { acquire: async () => true, release: async () => {} },
      history: { listRuns: async () => [] },
    };

    await runTick(deps, makeConfig());
    const retryWrite = exec.mock.calls.find(
      (call) => Array.isArray(call[1]) && call[1].join(" ").includes(RETRY_CONTEXT_PATH),
    );
    expect(retryWrite).toBeUndefined();
    expect(capturedContext?.retryContext).toBeUndefined();
  });
});

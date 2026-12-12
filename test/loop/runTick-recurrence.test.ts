import { describe, expect, it, vi } from "vitest";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import type { Comment } from "../../src/loop/ports.js";
import { recurrenceComment } from "../../src/loop/recurrence.js";

// ---------------------------------------------------------------------------
// Engine wiring for the recurrence spec (specs/recurring-issues.spec.md),
// written directly against that spec: a recurring item's `done` outcome
// reschedules it via comment + reset, a not-yet-due recurring item is
// dropped before the item cap, and every other outcome/non-recurring item is
// untouched.
// ---------------------------------------------------------------------------

type WorkItem = { id: string; title: string; description?: string };
type Workspace = { id: string; backend: string; ref: string; branch: string; dir: string };
type AgentOutcome =
  | { status: "done"; summary: string }
  | { status: "blocked"; questions: string }
  | { status: "failed"; error: string }
  | { status: "noop" };

const dummyExec = { exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false };

function makeConfig(): GhostrailConfig {
  const config = {
    factory: { name: "ghostrail", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { state: "Todo", labels: [] } },
    agent: { kind: "claude-code", prompt: "./prompt.md", allowedTools: ["Edit"] },
    backend: { kind: "fake" },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 5,
      budgetUsdPerItem: 5,
      timeoutMs: 1_800_000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 7_200_000,
      concurrency: 1,
    },
    output: { openPr: true, autoMerge: false, branchPrefix: "gr" },
  };
  return config as unknown as GhostrailConfig;
}

interface DepsOptions {
  eligible?: WorkItem[];
  commentsByItem?: Record<string, Comment[]>;
  agent?: (item: WorkItem) => AgentOutcome;
}

function makeDeps(opts: DepsOptions = {}) {
  const eligible = opts.eligible ?? [];
  const commentsByItem = opts.commentsByItem ?? {};
  const agentFn = opts.agent ?? ((): AgentOutcome => ({ status: "done", summary: "did it" }));

  const listEligible = vi.fn(async () => eligible);
  const claim = vi.fn(async (_item: WorkItem) => true);
  const comment = vi.fn(async (_item: WorkItem, _body: string) => {});
  const reassignToHuman = vi.fn(async (_item: WorkItem) => {});
  const reset = vi.fn(async (_item: WorkItem) => {});
  const listComments = vi.fn(async (item: WorkItem) => commentsByItem[item.id] ?? []);

  const provision = vi.fn(
    async (): Promise<Workspace> => ({
      id: "ws",
      backend: "fake",
      ref: "ref",
      branch: "branch",
      dir: "/ws",
    }),
  );
  const exec = vi.fn(async () => dummyExec);
  const stream = vi.fn(async () => dummyExec);
  const teardown = vi.fn(async () => {});
  const run = vi.fn(async (ctx: { item: WorkItem }) => agentFn(ctx.item));
  const gateRun = vi.fn(async () => ({ passed: true, steps: [] }));
  const openPullRequest = vi.fn(async () => ({ number: 1, url: "https://example.test/pr/1" }));
  const acquire = vi.fn(async () => true);
  const release = vi.fn(async () => {});

  const deps = {
    repoPath: "/repo",
    source: { listEligible, claim, comment, reassignToHuman, reset, listComments },
    backend: { kind: "fake", provision, exec, stream, teardown },
    agent: { run },
    gate: { run: gateRun },
    publisher: { openPullRequest },
    lock: { acquire, release },
  } as unknown as LoopDeps;

  return {
    deps,
    spies: {
      listEligible,
      claim,
      comment,
      reassignToHuman,
      reset,
      listComments,
      run,
      provision,
    },
  };
}

function item(id: string, title: string, description?: string): WorkItem {
  return description === undefined ? { id, title } : { id, title, description };
}

describe("runTick — recurrence gating on discovery", () => {
  it("a non-recurring item's discovery gating never checks comments (workspace comment thread aside)", async () => {
    const { deps, spies } = makeDeps({ eligible: [item("A", "Fix the bug")] });

    const out = await runTick(deps, makeConfig());

    // The recurrence gate itself never calls listComments for a non-recurring
    // item; the single call below comes from writeCommentThread staging the
    // comment thread into the workspace, unrelated to recurrence.
    expect(spies.listComments).toHaveBeenCalledTimes(1);
    expect(out.results.map((r) => r.itemId)).toEqual(["A"]);
  });

  it("a recurring item with no prior schedule comment is due immediately", async () => {
    const { deps, spies } = makeDeps({ eligible: [item("A", "Weekly report #weekly")] });

    const out = await runTick(deps, makeConfig());

    // One call from the recurrence gate's due check, one from
    // writeCommentThread staging the comment thread into the workspace.
    expect(spies.listComments).toHaveBeenCalledTimes(2);
    expect(out.results.map((r) => r.itemId)).toEqual(["A"]);
  });

  it("a recurring item scheduled in the future is dropped before the item cap", async () => {
    const future = new Date(Date.now() + 3 * 24 * 3_600_000);
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      commentsByItem: {
        A: [
          {
            author: "bot",
            body: recurrenceComment({ label: "weekly", intervalMs: 1 }, future),
            createdAt: future.toISOString(),
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results).toEqual([]);
    expect(spies.claim).not.toHaveBeenCalled();
  });

  it("a recurring item scheduled in the past is due again", async () => {
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    const { deps } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      commentsByItem: {
        A: [
          {
            author: "bot",
            body: recurrenceComment({ label: "weekly", intervalMs: 1 }, past),
            createdAt: past.toISOString(),
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results.map((r) => r.itemId)).toEqual(["A"]);
  });

  it("a non-recurring item is unaffected even alongside a not-yet-due recurring one", async () => {
    const future = new Date(Date.now() + 3 * 24 * 3_600_000);
    const { deps } = makeDeps({
      eligible: [item("A", "Weekly report #weekly"), item("B", "Fix the bug")],
      commentsByItem: {
        A: [
          {
            author: "bot",
            body: recurrenceComment({ label: "weekly", intervalMs: 1 }, future),
            createdAt: future.toISOString(),
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results.map((r) => r.itemId)).toEqual(["B"]);
  });

  it("ignores an untrusted far-future recurrence marker when trustedRecurrenceAuthors is set", async () => {
    const spoofedFarFuture = new Date("9999-12-31T00:00:00.000Z");
    const { deps } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      commentsByItem: {
        A: [
          {
            author: "attacker@external.test",
            body: recurrenceComment({ label: "weekly", intervalMs: 1 }, spoofedFarFuture),
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });
    deps.trustedRecurrenceAuthors = ["bot@example.com"];

    const out = await runTick(deps, makeConfig());

    expect(out.results.map((r) => r.itemId)).toEqual(["A"]);
  });

  it("ignores a spoofed far-future recurrence marker using source.getTrustedAuthors()", async () => {
    const spoofedFarFuture = new Date("9999-12-31T00:00:00.000Z");
    const { deps } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      commentsByItem: {
        A: [
          {
            author: "attacker@example.com",
            body: recurrenceComment({ label: "weekly", intervalMs: 1 }, spoofedFarFuture),
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });
    const getTrustedAuthors = vi.fn(async () => ["bot@example.com"]);
    deps.source.getTrustedAuthors = getTrustedAuthors;

    const out = await runTick(deps, makeConfig());

    expect(getTrustedAuthors).toHaveBeenCalledTimes(1);
    expect(out.results.map((r) => r.itemId)).toEqual(["A"]);
  });
});

describe("runTick — rescheduling a recurring item on done", () => {
  it("a recurring item's done outcome comments the schedule and resets it back to the pool", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      agent: () => ({ status: "done", summary: "shipped the report" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.comment.mock.calls[0]?.[1]).toMatch(/ghostrail:recur next=/);
  });

  it("a non-recurring item's done outcome never comments or resets", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Fix the bug")],
      agent: () => ({ status: "done", summary: "fixed it" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(spies.reset).not.toHaveBeenCalled();
    expect(spies.comment).not.toHaveBeenCalled();
  });

  it("a recurring item's noop outcome is unaffected: no reset, the usual reassign", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("noop");
    expect(spies.reset).not.toHaveBeenCalled();
    expect(spies.reassignToHuman).toHaveBeenCalledTimes(1);
    // The noop's own comment happens, but never the recurrence marker.
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.comment.mock.calls[0]?.[1]).not.toMatch(/ghostrail:recur/);
  });

  it("a recurring item's failed outcome is unaffected: the usual comment + reset, no recurrence marker", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      agent: () => ({ status: "failed", error: "boom" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("failed");
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect(spies.comment.mock.calls[0]?.[1]).not.toMatch(/ghostrail:recur/);
  });

  it("isolates rescheduleIfRecurring errors so a completed PR run is not reset or misrecorded as failed (AUD-025)", async () => {
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      agent: () => ({ status: "done", summary: "shipped the report" }),
    });
    const warnings: string[] = [];
    deps.logger = { info: () => {}, warn: (m) => warnings.push(m) };
    deps.source.comment = vi.fn(async () => {
      throw new Error("Linear API 503");
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.prUrl).toBeDefined();
    expect(spies.reset).not.toHaveBeenCalled();
    expect(warnings.some((w) => w.includes("failed to reschedule recurring item"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// A branch per cycle (specs/recurring-issues.spec.md, "A branch per cycle").
//
// The engine always branches fresh from the base and the publisher refuses to
// force-push over a branch that still has an open PR, so reusing one branch
// across cycles fails every cycle whose predecessor is unmerged, which is the
// case the feature exists to serve. A recurring item's branch therefore
// carries the cycle it belongs to (TJ-1689).
// ---------------------------------------------------------------------------

/**
 * The cycle tag the spec calls for, `YYYYMMDD-HHMM` in UTC, derived here from
 * the spec's wording rather than from the engine, so these assertions do not
 * inherit the formatting decision they are checking.
 */
function expectedTag(at: Date): string {
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  const date = `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1, 2)}${pad(at.getUTCDate(), 2)}`;
  return `${date}-${pad(at.getUTCHours(), 2)}${pad(at.getUTCMinutes(), 2)}`;
}

/** A past "next eligible" marker, i.e. a cycle that has come due. */
function dueMarker(at: Date): Comment {
  return {
    author: "bot",
    body: recurrenceComment({ label: "weekly", intervalMs: 1 }, at),
    createdAt: at.toISOString(),
  };
}

/** The branch the one provisioned workspace was asked for. */
function provisionedBranch(provision: { mock: { calls: unknown[][] } }): string {
  expect(provision.mock.calls).toHaveLength(1);
  return (provision.mock.calls[0]?.[0] as { branch: string }).branch;
}

describe("runTick — a recurring item gets a branch per cycle", () => {
  it("a due recurring item's branch carries the cycle that made it due", async () => {
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    const { deps, spies } = makeDeps({
      eligible: [item("A", "Weekly report #weekly")],
      commentsByItem: { A: [dueMarker(past)] },
    });

    await runTick(deps, makeConfig());

    expect(provisionedBranch(spies.provision)).toBe(
      `gr/a-weekly-report-weekly-${expectedTag(past)}`,
    );
  });

  it("two cycles of one item ask for two different branches", async () => {
    // Both already past, so both cycles are due; a week apart, so they are
    // different cycles.
    const first = new Date(Date.now() - 14 * 24 * 3_600_000);
    const second = new Date(Date.now() - 7 * 24 * 3_600_000);

    const runCycle = async (markerAt: Date): Promise<string> => {
      const { deps, spies } = makeDeps({
        eligible: [item("A", "Weekly report #weekly")],
        commentsByItem: { A: [dueMarker(markerAt)] },
      });
      await runTick(deps, makeConfig());
      return provisionedBranch(spies.provision);
    };

    // The whole point: cycle 2 must not land on the branch cycle 1 left an
    // open PR on.
    expect(await runCycle(first)).not.toBe(await runCycle(second));
  });

  it("every attempt at one cycle asks for the same branch, so a retry still recovers", async () => {
    // One past marker, read twice: the same cycle, attempted twice.
    const markerAt = new Date(Date.now() - 7 * 24 * 3_600_000);

    const runCycle = async (): Promise<string> => {
      const { deps, spies } = makeDeps({
        eligible: [item("A", "Weekly report #weekly")],
        commentsByItem: { A: [dueMarker(markerAt)] },
      });
      await runTick(deps, makeConfig());
      return provisionedBranch(spies.provision);
    };

    expect(await runCycle()).toBe(await runCycle());
  });

  it("a recurring item's first cycle keeps the untagged branch name", async () => {
    const { deps, spies } = makeDeps({ eligible: [item("A", "Weekly report #weekly")] });

    await runTick(deps, makeConfig());

    expect(provisionedBranch(spies.provision)).toBe("gr/a-weekly-report-weekly");
  });

  it("a non-recurring item's branch is untouched by any of this", async () => {
    const { deps, spies } = makeDeps({ eligible: [item("A", "Fix the bug")] });

    await runTick(deps, makeConfig());

    expect(provisionedBranch(spies.provision)).toBe("gr/a-fix-the-bug");
  });
});

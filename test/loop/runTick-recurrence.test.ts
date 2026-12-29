import { describe, expect, it, vi } from "vitest";
import type { GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, runTick } from "../../src/loop/index.js";
import { type Comment, SubIssueLimitError } from "../../src/loop/ports.js";
import { recurrenceComment } from "../../src/loop/recurrence.js";

// ---------------------------------------------------------------------------
// Engine wiring for the recurrence spec (specs/recurring-issues.spec.md),
// written directly against that spec: a recurring item's `done` outcome
// reschedules it via comment + reset, a not-yet-due recurring item is
// dropped before the item cap, and every other outcome/non-recurring item is
// untouched.
// ---------------------------------------------------------------------------

type WorkItem = { id: string; title: string; url?: string; description?: string };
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

// ---------------------------------------------------------------------------
// Per-cycle child sub-issues for recurring items (specs/recurring-child-sub-issues.spec.md)
// ---------------------------------------------------------------------------

interface SubIssueDepsOptions extends DepsOptions {
  existingSubIssues?: Record<string, WorkItem[]>;
  createdChild?: WorkItem;
  gate?: () => Promise<{
    passed: boolean;
    steps: { name: string; exitCode: number; durationMs: number }[];
  }>;
}

function makeSubIssueDeps(opts: SubIssueDepsOptions = {}) {
  const base = makeDeps(opts);
  const subIssuesByParent = opts.existingSubIssues ?? {};
  const listSubIssues = vi.fn(async (parent: WorkItem) => subIssuesByParent[parent.id] ?? []);
  let createdSeq = 1;
  const createSubIssue = vi.fn(
    async (parent: WorkItem, spec: { title: string; description?: string }): Promise<WorkItem> => {
      if (opts.createdChild !== undefined) return opts.createdChild;
      const prefix = parent.id.startsWith("GH-") ? "GH" : "TJ";
      const num = 500 + createdSeq++;
      // Intentionally omit `description` on return, matching LinearSource and GitHubIssuesSource.
      return {
        id: `${prefix}-${num}`,
        title: spec.title,
        url: `https://tracker.test/${prefix}-${num}`,
      };
    },
  );
  const openPullRequest = vi.fn(async (_item: WorkItem) => ({
    number: 7,
    url: "https://example.test/pr/7",
  }));
  base.deps.source.listSubIssues = listSubIssues;
  base.deps.source.createSubIssue = createSubIssue;
  base.deps.publisher.openPullRequest = openPullRequest;
  if (opts.gate !== undefined) {
    base.deps.gate.run = vi.fn(opts.gate);
  }
  const writtenFiles: string[] = [];
  base.deps.backend.exec = vi.fn(async (_ws, args) => {
    const script = args[2] ?? "";
    const match = /printf %s '([^']+)' \| base64 -d/.exec(script);
    writtenFiles.push(
      match?.[1] === undefined ? args.join(" ") : Buffer.from(match[1], "base64").toString("utf8"),
    );
    return dummyExec;
  });
  const events: { type: string; itemId?: string; branch?: string }[] = [];
  base.deps.events = {
    emit: vi.fn(async (event: { type: string; itemId?: string; branch?: string }) => {
      events.push(event);
    }),
  } as unknown as LoopDeps["events"];
  return {
    deps: base.deps,
    spies: {
      ...base.spies,
      listSubIssues,
      createSubIssue,
      openPullRequest,
    },
    writtenFiles,
    events,
  };
}

describe("runTick — recurring child sub-issues", () => {
  it("spawns a stripped Linear child sub-issue, opens PR against the child, and resets the parent", async () => {
    const parent = item(
      "TJ-2312",
      "Weekly provider freshness check #weekly",
      "Check all providers #every-7d\n\nRecord updates.",
    );
    const { deps, spies, events } = makeSubIssueDeps({
      eligible: [parent],
      commentsByItem: {
        "TJ-2312": [
          {
            author: "timothy",
            body: "Nominate provider-acme for this week",
            createdAt: "2026-12-26T10:00:00.000Z",
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.state).toBe("done");
    expect(out.results[0]?.itemId).toBe("TJ-2312");

    // Child sub-issue was created under parent with recurrence tags stripped and cycle marker embedded.
    expect(spies.createSubIssue).toHaveBeenCalledTimes(1);
    const [createdParent, spec] = spies.createSubIssue.mock.calls[0] as [
      WorkItem,
      { title: string; description?: string },
    ];
    expect(createdParent.id).toBe("TJ-2312");
    expect(spec.title).toMatch(/^Weekly provider freshness check \(\d{4}-\d{2}-\d{2}\)$/);
    expect(spec.title).not.toMatch(/#weekly/i);
    expect(spec.description).toContain("Check all providers");
    expect(spec.description).not.toMatch(/#every-7d/i);
    expect(spec.description).toContain("<!-- ghostrail:cycle key=initial -->");

    // Branch uses standard <prefix>/<child-id>-<slug> without a duplicate cycle suffix and never mentions the parent ID.
    const branch = provisionedBranch(spies.provision);
    expect(branch).toMatch(/^gr\/tj-501-weekly-provider-freshness-check-/);
    expect(branch).not.toMatch(/-\d{8}-\d{4}$/);
    expect(branch).not.toContain("2312");

    // Agent receives child identity plus parent's stripped description (without internal cycle marker).
    const agentItem = (spies.run.mock.calls[0]?.[0] as { item: WorkItem }).item;
    expect(agentItem.id).toBe("TJ-501");
    expect(agentItem.description).toBe("Check all providers\n\nRecord updates.");

    // Publisher opens PR against child, never parent.
    const publishedItem = spies.openPullRequest.mock.calls[0]?.[0] as WorkItem;
    expect(publishedItem.id).toBe("TJ-501");

    // Parent gets the recurrence comment and is reset; child is NOT reset.
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2312");
    expect(spies.comment.mock.calls[0]?.[1]).toContain("TJ-501");
    expect(spies.comment.mock.calls[0]?.[1]).toMatch(/ghostrail:recur next=/);
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect((spies.reset.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2312");

    // Run store claimed event stays keyed on parent ID for retry/backoff continuity.
    const claimedEvent = events.find((e) => e.type === "claimed");
    expect(claimedEvent?.itemId).toBe("TJ-2312");
  });

  it("spawns a stripped GitHub child sub-issue (GH-*) and forwards parent comments to workspace", async () => {
    const parent = item("GH-10", "Monthly audit #monthly", "Audit dependencies.");
    const { deps, spies, writtenFiles } = makeSubIssueDeps({
      eligible: [parent],
      commentsByItem: {
        "GH-10": [
          {
            author: "alice",
            body: "Include transitive packages",
            createdAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(spies.createSubIssue).toHaveBeenCalledTimes(1);
    expect(provisionedBranch(spies.provision)).toMatch(
      /^gr\/gh-501-monthly-audit-\d{4}-\d{2}-\d{2}$/,
    );
    const publishedItem = spies.openPullRequest.mock.calls[0]?.[0] as WorkItem;
    expect(publishedItem.id).toBe("GH-501");
    expect(writtenFiles.some((cmd) => cmd.includes("Include transitive packages"))).toBe(true);
  });

  it("reuses an existing Cycle 1 child matching key=initial even on a later date", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly", "Standing instructions");
    const existingInitialChild: WorkItem = {
      id: "TJ-2350",
      title: "Weekly check (2026-12-20)",
      description: "Standing instructions\n\n<!-- ghostrail:cycle key=initial -->",
      url: "https://tracker.test/TJ-2350",
    };
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      existingSubIssues: { "TJ-2312": [existingInitialChild] },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(spies.createSubIssue).not.toHaveBeenCalled();
    expect(provisionedBranch(spies.provision)).toBe("gr/tj-2350-weekly-check-2026-12-20");
    expect((spies.openPullRequest.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2350");
  });

  it("reuses an existing child sub-issue matching the current cycle key on retry (idempotent)", async () => {
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    const key = expectedTag(past);
    const parent = item("TJ-2312", "Weekly check #weekly", "Standing instructions");
    const existingChild: WorkItem = {
      id: "TJ-2399",
      title: "Weekly check (2026-12-24)",
      description: `Standing instructions\n\n<!-- ghostrail:cycle key=${key} -->`,
      url: "https://tracker.test/TJ-2399",
    };

    const { deps, spies, writtenFiles } = makeSubIssueDeps({
      eligible: [parent],
      existingSubIssues: { "TJ-2312": [existingChild] },
      commentsByItem: {
        "TJ-2312": [
          dueMarker(past),
          {
            author: "timothy",
            body: "Parent nomination",
            createdAt: "2026-12-24T01:00:00.000Z",
          },
        ],
        "TJ-2399": [
          {
            author: "bot",
            body: "Previous attempt failed",
            createdAt: "2026-12-24T02:00:00.000Z",
          },
        ],
      },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(spies.createSubIssue).not.toHaveBeenCalled();
    expect(provisionedBranch(spies.provision)).toBe("gr/tj-2399-weekly-check-2026-12-24");
    expect((spies.openPullRequest.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2399");
    // Both parent comments and reused child comments are staged into .ghostrail/comments.md.
    expect(
      writtenFiles.some(
        (cmd) => cmd.includes("Parent nomination") && cmd.includes("Previous attempt failed"),
      ),
    ).toBe(true);
  });

  it("comments errors on the child and resets the parent on failed outcomes without rescheduling", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly");
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      agent: () => ({ status: "failed", error: "provider API down" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("failed");
    expect(out.results[0]?.itemId).toBe("TJ-2312");
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-501");
    expect(spies.comment.mock.calls[0]?.[1]).toContain("provider API down");
    expect(spies.comment.mock.calls[0]?.[1]).not.toMatch(/ghostrail:recur/);
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect((spies.reset.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2312");
  });

  it("comments gate failure on the child and resets the parent when the gate fails", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly");
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      gate: async () => ({
        passed: false,
        steps: [{ name: "test", exitCode: 1, durationMs: 10 }],
      }),
    });
    const config = makeConfig();
    config.gate.commands = ["pnpm test"];

    const out = await runTick(deps, config);

    expect(out.results[0]?.state).toBe("failed");
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-501");
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect((spies.reset.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2312");
    expect(spies.openPullRequest).not.toHaveBeenCalled();
  });

  it("hands both child and parent back to a human on blocked outcomes without resetting", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly");
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      agent: () => ({ status: "blocked", questions: "Which provider tier should I use?" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("blocked");
    expect(spies.reset).not.toHaveBeenCalled();
    expect(spies.comment).toHaveBeenCalledTimes(2);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-501");
    expect(spies.comment.mock.calls[0]?.[1]).toContain("Which provider tier");
    expect((spies.comment.mock.calls[1]?.[0] as WorkItem).id).toBe("TJ-2312");
    expect(spies.comment.mock.calls[1]?.[1]).toContain("TJ-501");
    expect(spies.comment.mock.calls[1]?.[1]).not.toMatch(/ghostrail:recur/);
    expect(spies.reassignToHuman.mock.calls.map((c) => (c[0] as WorkItem).id)).toEqual([
      "TJ-501",
      "TJ-2312",
    ]);
  });

  it("hands both child and parent back to a human on noop outcomes without resetting", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly");
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      agent: () => ({ status: "noop" }),
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("noop");
    expect(spies.reset).not.toHaveBeenCalled();
    expect(spies.comment).toHaveBeenCalledTimes(2);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-501");
    expect((spies.comment.mock.calls[1]?.[0] as WorkItem).id).toBe("TJ-2312");
    expect(spies.comment.mock.calls[1]?.[1]).toContain("TJ-501");
    expect(spies.comment.mock.calls[1]?.[1]).not.toMatch(/ghostrail:recur/);
    expect(spies.reassignToHuman.mock.calls.map((c) => (c[0] as WorkItem).id)).toEqual([
      "TJ-501",
      "TJ-2312",
    ]);
  });

  it("skips any cycle child returned directly by listEligible as defense-in-depth", async () => {
    const cycleChild = item(
      "TJ-501",
      "Weekly check (2026-12-27)",
      "Standing instructions\n\n<!-- ghostrail:cycle key=initial -->",
    );
    const { deps, spies } = makeSubIssueDeps({
      eligible: [cycleChild],
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results).toEqual([]);
    expect(spies.claim).not.toHaveBeenCalled();
  });

  it("falls back to single-issue recurrence when the source does not support sub-issues", async () => {
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    const { deps, spies } = makeDeps({
      eligible: [item("TJ-2312", "Weekly check #weekly")],
      commentsByItem: { "TJ-2312": [dueMarker(past)] },
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(provisionedBranch(spies.provision)).toBe(
      `gr/tj-2312-weekly-check-weekly-${expectedTag(past)}`,
    );
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(spies.comment.mock.calls[0]?.[1]).toMatch(/ghostrail:recur next=/);
  });

  it("falls back to single-issue cycle-tagged branch when createSubIssue throws SubIssueLimitError", async () => {
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    const parent = item("GH-10", "Daily check #daily", "Check freshness.");
    const hundredOldChildren: WorkItem[] = Array.from({ length: 100 }, (_, i) => ({
      id: `GH-${100 + i}`,
      title: `Daily check (2026-01-${String((i % 28) + 1).padStart(2, "0")})`,
      description: `Check freshness.\n\n<!-- ghostrail:cycle key=20260101-${String(i).padStart(4, "0")} -->`,
    }));
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
      existingSubIssues: { "GH-10": hundredOldChildren },
      commentsByItem: { "GH-10": [dueMarker(past)] },
    });
    const warnings: string[] = [];
    deps.logger = { info: () => {}, warn: (m) => warnings.push(m) };
    deps.source.createSubIssue = vi.fn(async () => {
      throw new SubIssueLimitError("HTTP 422: Parent issue has reached the sub-issue limit");
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("done");
    expect(provisionedBranch(spies.provision)).toBe(
      `gr/gh-10-daily-check-daily-${expectedTag(past)}`,
    );
    expect((spies.openPullRequest.mock.calls[0]?.[0] as WorkItem).id).toBe("GH-10");
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect(warnings.some((w) => w.includes("falling back to single-issue cycle branch"))).toBe(
      true,
    );
  });

  it("retries transiently instead of falling back on 502 or API rate limit errors even with 100+ existing children", async () => {
    const parent = item("TJ-2312", "Daily check #daily", "Capture provider capabilities");
    const hundredChildren: WorkItem[] = Array.from({ length: 105 }, (_, i) => ({
      id: `TJ-${3000 + i}`,
      title: "Daily check (2026-01-01)",
      description: `<!-- ghostrail:cycle key=20260101-${String(i).padStart(4, "0")} -->`,
    }));

    for (const errorMessage of [
      "gh api --method POST repos/o/r/issues/10/sub_issues failed: HTTP 502 Bad Gateway",
      "API rate limit exceeded",
      "Linear HTTP 503: Service Unavailable",
    ]) {
      const { deps, spies } = makeSubIssueDeps({
        eligible: [parent],
        existingSubIssues: { "TJ-2312": hundredChildren },
      });
      deps.source.createSubIssue = vi.fn(async () => {
        throw new Error(errorMessage);
      });

      const out = await runTick(deps, makeConfig());

      expect(out.results[0]?.state).toBe("failed");
      expect(out.results[0]?.failureKind).toBe("transient");
      expect(spies.openPullRequest).not.toHaveBeenCalled();
      expect(spies.reset).toHaveBeenCalledTimes(1);
    }
  });

  it("posts a redacted error comment on the cycle child and resets the parent on unexpected error after child resolution", async () => {
    const parent = item("TJ-2312", "Weekly check #weekly");
    const { deps, spies } = makeSubIssueDeps({
      eligible: [parent],
    });
    deps.secrets = ["super-secret-token"];
    deps.backend.provision = vi.fn(async () => {
      throw new Error("worktree failed with super-secret-token");
    });

    const out = await runTick(deps, makeConfig());

    expect(out.results[0]?.state).toBe("failed");
    expect(out.results[0]?.failureKind).toBe("transient");
    expect(spies.comment).toHaveBeenCalledTimes(1);
    expect((spies.comment.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-501");
    expect(spies.comment.mock.calls[0]?.[1]).toContain("worktree failed");
    expect(spies.comment.mock.calls[0]?.[1]).not.toContain("super-secret-token");
    expect(spies.reset).toHaveBeenCalledTimes(1);
    expect((spies.reset.mock.calls[0]?.[0] as WorkItem).id).toBe("TJ-2312");
  });
});

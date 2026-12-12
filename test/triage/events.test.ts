import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import type { Agent, AgentOutcome, Lock, TriageSource } from "../../src/loop/ports.js";
import type { EventSink, RunEvent } from "../../src/store/events.js";
import {
  TRIAGE_PLAN_PATH,
  TRIAGE_RUN_KIND,
  type TriageDeps,
  triageSummary,
  triageTick,
} from "../../src/triage/engine.js";

/**
 * Oracle: specs/triage-run-events.spec.md (TJ-1666), written from the issue
 * before the implementation.
 */

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function makeConfig(): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
    agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: ["pnpm test"] },
    guardrails: {
      maxItemsPerRun: 3,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 5,
      claimTtlMs: 1000,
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
    triage: { prompt: "prompts/triage.md", eligible: { labels: [] } },
  };
}

function makeBackend(planStdout: string, overrides: Partial<Backend> = {}): Backend {
  return {
    kind: "fake",
    provision: vi.fn(
      async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w",
        backend: "fake",
        ref: "/w",
        branch: spec.branch,
      }),
    ),
    exec: vi.fn(async (_ws: Workspace, command: readonly string[]): Promise<ExecResult> => {
      if (
        (command.length === 2 && command[0] === "cat" && command[1] === TRIAGE_PLAN_PATH) ||
        (command[0] === "sh" && command[1] === "-c" && command[4] === TRIAGE_PLAN_PATH)
      ) {
        return { ...ok, stdout: planStdout };
      }
      return ok;
    }),
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
    ...overrides,
  } as Backend;
}

function makeSource(opts?: { claim?: boolean }): TriageSource {
  let subCount = 0;
  return {
    listEligible: vi.fn(async () => [{ id: "TJ-1", title: "Bug" }]),
    listSubIssues: vi.fn(async () => []),
    claim: vi.fn(async () => opts?.claim ?? true),
    comment: vi.fn(async () => {}),
    listComments: vi.fn(async () => []),
    reassignToHuman: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    createSubIssue: vi.fn(async (_parent, spec) => {
      subCount += 1;
      return { id: `SUB-${subCount}`, title: spec.title };
    }),
    linkBlockedBy: vi.fn(async () => {}),
    markDecomposed: vi.fn(async () => {}),
  };
}

function makeAgent(outcome: AgentOutcome): Agent {
  return { run: vi.fn(async () => outcome) };
}

const lock: Lock = { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) };

/** A sink that records everything, plus the events it saw. */
function recorder(): { sink: EventSink; events: RunEvent[] } {
  const events: RunEvent[] = [];
  return {
    events,
    sink: {
      emit: async (event) => {
        events.push(event);
      },
    },
  };
}

const SPLIT_PLAN = JSON.stringify({
  status: "split",
  subIssues: [{ title: "Part A" }, { title: "Part B", dependsOn: [0] }],
});

function makeDeps(over: Partial<TriageDeps>): TriageDeps {
  return {
    repoPath: "/repo",
    source: makeSource(),
    backend: makeBackend(SPLIT_PLAN),
    agent: makeAgent({ status: "done", summary: "ok" }),
    lock,
    ...over,
  };
}

describe("triage run events", () => {
  it("emits claimed, provisioned, agent_finished, and outcome, in that order", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    expect(events.map((event) => event.type)).toEqual([
      "claimed",
      "provisioned",
      "agent_finished",
      "outcome",
    ]);
  });

  it("puts every event for one item under a single run id", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    const runIds = new Set(events.map((event) => event.runId));
    expect(runIds.size).toBe(1);
  });

  it("gives each triaged item its own run id, so each gets its own row", async () => {
    const source = makeSource();
    source.listEligible = vi.fn(async () => [
      { id: "TJ-1", title: "One" },
      { id: "TJ-2", title: "Two" },
    ]);
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink, source }), makeConfig());

    const claimed = events.filter((event) => event.type === "claimed");
    expect(claimed).toHaveLength(2);
    expect(new Set(claimed.map((event) => event.runId)).size).toBe(2);
  });

  it("marks the row kind as triage, so it is never read as a fix-loop run", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    const claimed = events.find((event) => event.type === "claimed");
    expect(claimed).toMatchObject({ itemId: "TJ-1", title: "Bug", kind: TRIAGE_RUN_KIND });
    expect(TRIAGE_RUN_KIND).toBe("triage");
  });

  it("records the backend and the triage branch it provisioned", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    const provisioned = events.find((event) => event.type === "provisioned");
    expect(provisioned).toMatchObject({ backend: "local-worktree" });
    expect((provisioned as { branch: string }).branch).toContain("triage");
  });

  it("carries the agent's status and cost onto the row", async () => {
    const { sink, events } = recorder();
    const agent = makeAgent({ status: "done", summary: "ok", costUsd: 1.25 });
    await triageTick(makeDeps({ events: sink, agent }), makeConfig());

    expect(events.find((event) => event.type === "agent_finished")).toMatchObject({
      status: "done",
      costUsd: 1.25,
    });
  });

  it("omits costUsd when the agent reported none, rather than recording zero", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    expect(events.find((event) => event.type === "agent_finished")).not.toHaveProperty("costUsd");
  });

  it("says what a split produced, since a triage row has no PR to speak for it", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    const outcome = events.find((event) => event.type === "outcome");
    expect(outcome).toMatchObject({ state: "split" });
    expect((outcome as { summary: string }).summary).toContain("2 sub-issues");
    expect((outcome as { summary: string }).summary).toContain("SUB-1");
  });

  it("never emits pr_opened or gate_step: triage opens no PR and runs no gate", async () => {
    const { sink, events } = recorder();
    await triageTick(makeDeps({ events: sink }), makeConfig());

    expect(events.some((event) => event.type === "pr_opened")).toBe(false);
    expect(events.some((event) => event.type === "gate_step")).toBe(false);
  });

  it("emits no events at all for an item whose claim was lost", async () => {
    const { sink, events } = recorder();
    const source = makeSource({ claim: false });
    await triageTick(makeDeps({ events: sink, source }), makeConfig());

    expect(events).toEqual([]);
  });

  it("closes out a failed item with an outcome carrying the error", async () => {
    const { sink, events } = recorder();
    const agent = makeAgent({ status: "failed", error: "agent exploded" });
    await triageTick(makeDeps({ events: sink, agent }), makeConfig());

    expect(events.find((event) => event.type === "outcome")).toMatchObject({
      state: "failed",
      error: "agent exploded",
    });
  });

  it("still emits an outcome when the pass throws partway and resets the item", async () => {
    const { sink, events } = recorder();
    const backend = makeBackend(SPLIT_PLAN, {
      provision: vi.fn(async () => {
        throw new Error("no workspace for you");
      }),
    });
    const results = await triageTick(makeDeps({ events: sink, backend }), makeConfig());

    expect(results.results[0]).toMatchObject({ state: "failed" });
    const outcome = events.find((event) => event.type === "outcome");
    expect(outcome).toMatchObject({ state: "failed", error: "no workspace for you" });
  });

  it("finishes the pass when the sink throws: losing a row never loses the work", async () => {
    const exploding: EventSink = {
      emit: async () => {
        throw new Error("store is down");
      },
    };
    const source = makeSource();
    const results = await triageTick(makeDeps({ events: exploding, source }), makeConfig());

    expect(results.results[0]).toMatchObject({ state: "split" });
    expect(source.createSubIssue).toHaveBeenCalledTimes(2);
  });

  it("changes nothing when no sink is wired in", async () => {
    const source = makeSource();
    const results = await triageTick(makeDeps({ source }), makeConfig());

    expect(results.results[0]).toMatchObject({ itemId: "TJ-1", state: "split" });
  });
});

describe("triageSummary", () => {
  it("names the count and the created ids for a split", () => {
    expect(triageSummary({ itemId: "TJ-1", state: "split", createdIds: ["A", "B"] })).toBe(
      "Split into 2 sub-issues: A, B.",
    );
  });

  it("uses the singular for one sub-issue", () => {
    expect(triageSummary({ itemId: "TJ-1", state: "split", createdIds: ["A"] })).toBe(
      "Split into 1 sub-issue: A.",
    );
  });

  it("has no summary for a noop: the reason lives on the tracker comment", () => {
    expect(triageSummary({ itemId: "TJ-1", state: "noop" })).toBeUndefined();
  });

  it("has no summary for a failure: the error field carries it", () => {
    expect(triageSummary({ itemId: "TJ-1", state: "failed", error: "boom" })).toBeUndefined();
  });
});

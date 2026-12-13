import { describe, expect, it, vi } from "vitest";
import {
  IN_PROGRESS_STATE,
  LEARN_RUN_KIND,
  TRIAGE_RUN_KIND,
  applyEvent,
  displayState,
  emitEvent,
  emptyRow,
  foldRun,
  needsAction,
} from "../../src/store/index.js";
import type { EventSink, RunEvent, RunRow } from "../../src/store/index.js";

describe("emptyRow", () => {
  it("returns a fresh row with only the base fields set", () => {
    expect(emptyRow("r1")).toEqual({
      schemaVersion: 1,
      runId: "r1",
      gate: [],
      artifacts: [],
      events: 0,
    });
  });

  it("returns distinct gate/artifacts arrays across calls", () => {
    const a = emptyRow("r1");
    const b = emptyRow("r1");
    expect(a.gate).not.toBe(b.gate);
    expect(a.artifacts).not.toBe(b.artifacts);
  });
});

describe("applyEvent", () => {
  it("applies a claimed event with title", () => {
    const event: RunEvent = {
      type: "claimed",
      runId: "r",
      ts: 5,
      itemId: "TJ-1",
      title: "T",
    };
    const row = applyEvent(emptyRow("r"), event);
    expect(row.itemId).toBe("TJ-1");
    expect(row.title).toBe("T");
    expect(row.events).toBe(1);
    expect(row.startedAt).toBe(5);
    expect(row.finishedAt).toBe(5);
  });

  it("sets kind only when present on claimed", () => {
    const withKind = applyEvent(emptyRow("r"), {
      type: "claimed",
      runId: "r",
      ts: 1,
      itemId: "TJ-1",
      kind: "bug",
    });
    expect(withKind.kind).toBe("bug");
    expect(withKind.title).toBeUndefined();
  });

  it("does not mutate the input row", () => {
    const input = emptyRow("r");
    const output = applyEvent(input, {
      type: "gate_step",
      runId: "r",
      ts: 5,
      name: "lint",
      exitCode: 0,
      durationMs: 100,
    });
    expect(input.events).toBe(0);
    expect(input.gate).toEqual([]);
    expect(input.artifacts).toEqual([]);
    expect(input.gate).not.toBe(output.gate);
    expect(output.events).toBe(1);
  });

  it("does not share the artifacts array with the input", () => {
    const input = emptyRow("r");
    const output = applyEvent(input, {
      type: "artifact",
      runId: "r",
      ts: 5,
      name: "log",
      hash: "abc",
    });
    expect(input.artifacts).not.toBe(output.artifacts);
    expect(input.artifacts).toEqual([]);
  });

  it("tracks startedAt/finishedAt as min/max regardless of order", () => {
    const first = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 10,
      state: "running",
    });
    const second = applyEvent(first, {
      type: "outcome",
      runId: "r",
      ts: 3,
      state: "running",
    });
    expect(second.startedAt).toBe(3);
    expect(second.finishedAt).toBe(10);
  });

  it("accumulates gate steps in order", () => {
    const a = applyEvent(emptyRow("r"), {
      type: "gate_step",
      runId: "r",
      ts: 1,
      name: "lint",
      exitCode: 0,
      durationMs: 100,
    });
    const b = applyEvent(a, {
      type: "gate_step",
      runId: "r",
      ts: 2,
      name: "test",
      exitCode: 1,
      durationMs: 200,
    });
    expect(b.gate).toEqual([
      { name: "lint", exitCode: 0, durationMs: 100 },
      { name: "test", exitCode: 1, durationMs: 200 },
    ]);
  });

  it("accumulates artifacts in order", () => {
    const a = applyEvent(emptyRow("r"), {
      type: "artifact",
      runId: "r",
      ts: 1,
      name: "one",
      hash: "h1",
    });
    const b = applyEvent(a, {
      type: "artifact",
      runId: "r",
      ts: 2,
      name: "two",
      hash: "h2",
    });
    expect(b.artifacts).toEqual([
      { name: "one", hash: "h1" },
      { name: "two", hash: "h2" },
    ]);
  });

  it("leaves optional fields absent when the event omits them", () => {
    const row = applyEvent(emptyRow("r"), {
      type: "claimed",
      runId: "r",
      ts: 1,
      itemId: "TJ-1",
    });
    expect(row.itemId).toBe("TJ-1");
    expect(row.title).toBeUndefined();
    expect(row.kind).toBeUndefined();
  });

  it("sets url only when present on claimed", () => {
    const withUrl = applyEvent(emptyRow("r"), {
      type: "claimed",
      runId: "r",
      ts: 1,
      itemId: "TJ-1",
      url: "https://linear.app/acme/issue/TJ-1",
    });
    expect(withUrl.url).toBe("https://linear.app/acme/issue/TJ-1");

    const withoutUrl = applyEvent(emptyRow("r"), {
      type: "claimed",
      runId: "r",
      ts: 1,
      itemId: "TJ-1",
    });
    expect(withoutUrl.url).toBeUndefined();
  });

  it("lets a later claimed event's url overwrite an earlier one", () => {
    const first = applyEvent(emptyRow("r"), {
      type: "claimed",
      runId: "r",
      ts: 1,
      itemId: "TJ-1",
      url: "https://example.com/first",
    });
    const second = applyEvent(first, {
      type: "claimed",
      runId: "r",
      ts: 2,
      itemId: "TJ-1",
      url: "https://example.com/second",
    });
    expect(second.url).toBe("https://example.com/second");
  });

  it("sets backend and branch from provisioned", () => {
    const row = applyEvent(emptyRow("r"), {
      type: "provisioned",
      runId: "r",
      ts: 1,
      backend: "docker",
      branch: "feature/x",
    });
    expect(row.backend).toBe("docker");
    expect(row.branch).toBe("feature/x");
  });

  it("sets cost/token fields from agent_finished only when present", () => {
    const withAll = applyEvent(emptyRow("r"), {
      type: "agent_finished",
      runId: "r",
      ts: 1,
      status: "ok",
      costUsd: 0.5,
      tokensIn: 100,
      tokensOut: 200,
    });
    expect(withAll.costUsd).toBe(0.5);
    expect(withAll.tokensIn).toBe(100);
    expect(withAll.tokensOut).toBe(200);

    const withNone = applyEvent(emptyRow("r"), {
      type: "agent_finished",
      runId: "r",
      ts: 1,
      status: "ok",
    });
    expect(withNone.costUsd).toBeUndefined();
    expect(withNone.tokensIn).toBeUndefined();
    expect(withNone.tokensOut).toBeUndefined();
  });

  it("sets prNumber and prUrl from pr_opened", () => {
    const row = applyEvent(emptyRow("r"), {
      type: "pr_opened",
      runId: "r",
      ts: 1,
      prNumber: 42,
      prUrl: "https://example.com/pr/42",
    });
    expect(row.prNumber).toBe(42);
    expect(row.prUrl).toBe("https://example.com/pr/42");
  });

  it("sets state from outcome and error only when present", () => {
    const withError = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "failed",
      error: "boom",
    });
    expect(withError.state).toBe("failed");
    expect(withError.error).toBe("boom");

    const withoutError = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "done",
    });
    expect(withoutError.state).toBe("done");
    expect(withoutError.error).toBeUndefined();
  });

  it("sets summary from outcome only when present", () => {
    const withSummary = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "blocked",
      summary: "which endpoint should this call?",
    });
    expect(withSummary.summary).toBe("which endpoint should this call?");

    const withoutSummary = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "done",
    });
    expect(withoutSummary.summary).toBeUndefined();
  });

  it("lets a later outcome's summary overwrite an earlier one", () => {
    const first = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "failed",
      summary: "first",
    });
    const second = applyEvent(first, {
      type: "outcome",
      runId: "r",
      ts: 2,
      state: "done",
      summary: "second",
    });
    expect(second.summary).toBe("second");
  });

  it("sets failureKind from outcome only when present", () => {
    const withKind = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "failed",
      failureKind: "transient",
    });
    expect(withKind.failureKind).toBe("transient");

    const withoutKind = applyEvent(emptyRow("r"), {
      type: "outcome",
      runId: "r",
      ts: 1,
      state: "failed",
    });
    expect(withoutKind.failureKind).toBeUndefined();
  });
});

describe("displayState", () => {
  it("returns the in-progress fallback for an undefined state", () => {
    expect(displayState(undefined)).toBe(IN_PROGRESS_STATE);
    expect(displayState(undefined)).toBe("in-progress");
  });

  it("returns a terminal state unchanged", () => {
    for (const state of ["done", "blocked", "failed", "noop", "skipped"]) {
      expect(displayState(state)).toBe(state);
    }
  });
});

describe("needsAction", () => {
  it("is false for a run with no terminal state yet", () => {
    expect(needsAction({ state: undefined, kind: undefined })).toBe(false);
    expect(needsAction({ state: undefined, kind: TRIAGE_RUN_KIND })).toBe(false);
  });

  it("is false for a skipped run, whatever its kind", () => {
    expect(needsAction({ state: "skipped", kind: undefined })).toBe(false);
    expect(needsAction({ state: "skipped", kind: TRIAGE_RUN_KIND })).toBe(false);
  });

  it("is false for a triage or learn row that completed with noop", () => {
    expect(needsAction({ state: "noop", kind: TRIAGE_RUN_KIND })).toBe(false);
    expect(needsAction({ state: "noop", kind: LEARN_RUN_KIND })).toBe(false);
  });

  it("is true for a fix-loop or respond noop: reassigned to a human for a look", () => {
    expect(needsAction({ state: "noop", kind: undefined })).toBe(true);
  });

  it("is true for a PR ready for review or merge (done, responded, learned)", () => {
    expect(needsAction({ state: "done", kind: undefined })).toBe(true);
    expect(needsAction({ state: "responded", kind: undefined })).toBe(true);
    expect(needsAction({ state: "learned", kind: LEARN_RUN_KIND })).toBe(true);
  });

  it("is true for a triage split waiting for someone to assign a sub-issue", () => {
    expect(needsAction({ state: "split", kind: TRIAGE_RUN_KIND })).toBe(true);
  });

  it("is true for anything blocked or failed, any kind", () => {
    for (const kind of [undefined, TRIAGE_RUN_KIND, LEARN_RUN_KIND]) {
      expect(needsAction({ state: "blocked", kind })).toBe(true);
      expect(needsAction({ state: "failed", kind })).toBe(true);
    }
  });
});

describe("foldRun", () => {
  it("folds an empty sequence to emptyRow", () => {
    expect(foldRun("r", [])).toEqual(emptyRow("r"));
  });

  it("is equivalent to reducing applyEvent over emptyRow", () => {
    const events: RunEvent[] = [
      { type: "claimed", runId: "r", ts: 1, itemId: "TJ-1" },
      { type: "gate_step", runId: "r", ts: 2, name: "lint", exitCode: 0, durationMs: 5 },
      { type: "outcome", runId: "r", ts: 3, state: "done" },
    ];
    const reduced = events.reduce<RunRow>((acc, ev) => applyEvent(acc, ev), emptyRow("r"));
    expect(foldRun("r", events)).toEqual(reduced);
  });

  it("folds a full sequence to a complete row", () => {
    const events: RunEvent[] = [
      { type: "claimed", runId: "r", ts: 1, itemId: "TJ-1" },
      { type: "provisioned", runId: "r", ts: 2, backend: "docker", branch: "feature/x" },
      { type: "gate_step", runId: "r", ts: 3, name: "lint", exitCode: 0, durationMs: 50 },
      { type: "pr_opened", runId: "r", ts: 4, prNumber: 7, prUrl: "https://example.com/pr/7" },
      { type: "outcome", runId: "r", ts: 5, state: "done" },
    ];
    const row = foldRun("r", events);
    expect(row).toMatchObject({
      runId: "r",
      itemId: "TJ-1",
      backend: "docker",
      branch: "feature/x",
      state: "done",
      prNumber: 7,
      prUrl: "https://example.com/pr/7",
      events: 5,
      startedAt: 1,
      finishedAt: 5,
    });
    expect(row.gate).toEqual([{ name: "lint", exitCode: 0, durationMs: 50 }]);
  });

  it("preserves gate step order across a fold", () => {
    const events: RunEvent[] = [
      { type: "gate_step", runId: "r", ts: 1, name: "a", exitCode: 0, durationMs: 1 },
      { type: "gate_step", runId: "r", ts: 2, name: "b", exitCode: 0, durationMs: 2 },
      { type: "gate_step", runId: "r", ts: 3, name: "c", exitCode: 0, durationMs: 3 },
    ];
    const row = foldRun("r", events);
    expect(row.gate.map((g) => g.name)).toEqual(["a", "b", "c"]);
  });
});

describe("emitEvent", () => {
  const event: RunEvent = { type: "claimed", runId: "r", ts: 1, itemId: "TJ-1" };

  it("does nothing when the sink is undefined", async () => {
    await expect(emitEvent(undefined, event)).resolves.toBeUndefined();
  });

  it("forwards the event to the sink", async () => {
    const emit = vi.fn(async () => {});
    const sink: EventSink = { emit };
    await emitEvent(sink, event);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(event);
  });

  it("swallows a rejection from the sink", async () => {
    const sink: EventSink = { emit: vi.fn(async () => Promise.reject(new Error("full disk"))) };
    await expect(emitEvent(sink, event)).resolves.toBeUndefined();
  });
});

/**
 * Oracle: specs/respond-continues-its-run-row.spec.md (TJ-1665), "Cost
 * accumulates".
 */
describe("agent_finished totals", () => {
  const finished = (over: Partial<RunEvent> = {}): RunEvent =>
    ({
      type: "agent_finished",
      runId: "r1",
      ts: 1,
      status: "done",
      ...over,
    }) as RunEvent;

  it("reads back a single run's cost unchanged, as it always did", () => {
    const row = applyEvent(emptyRow("r1"), finished({ costUsd: 2.5, tokensIn: 10, tokensOut: 20 }));
    expect(row).toMatchObject({ costUsd: 2.5, tokensIn: 10, tokensOut: 20 });
  });

  it("adds a later agent run's cost to the row's total, rather than replacing it", () => {
    // A respond pass continuing the row of the run that opened the PR.
    let row = applyEvent(emptyRow("r1"), finished({ costUsd: 2.5, tokensIn: 10, tokensOut: 20 }));
    row = applyEvent(row, finished({ ts: 2, costUsd: 0.75, tokensIn: 3, tokensOut: 4 }));

    expect(row).toMatchObject({ costUsd: 3.25, tokensIn: 13, tokensOut: 24 });
  });

  it("leaves the running total alone when an agent reports no cost", () => {
    let row = applyEvent(emptyRow("r1"), finished({ costUsd: 2.5 }));
    row = applyEvent(row, finished({ ts: 2 }));

    expect(row.costUsd).toBe(2.5);
    expect(row.tokensIn).toBeUndefined();
  });

  it("starts the total from the first reported cost, not from zero", () => {
    let row = applyEvent(emptyRow("r1"), finished({ ts: 1 }));
    row = applyEvent(row, finished({ ts: 2, costUsd: 1.5 }));

    expect(row.costUsd).toBe(1.5);
  });
});

/**
 * Oracle: TJ-1676. The row's state is always the newest pass's, and what the
 * earlier passes said is kept as history rather than thrown away.
 */
describe("an outcome supersedes the row's account without discarding it", () => {
  const outcome = (over: Partial<RunEvent> = {}): RunEvent =>
    ({ type: "outcome", runId: "r1", ts: 1, state: "done", ...over }) as RunEvent;

  it("shows the latest failure, not the previous pass's summary", () => {
    let row = applyEvent(emptyRow("r1"), outcome({ state: "done", summary: "shipped the thing" }));
    row = applyEvent(row, outcome({ ts: 2, state: "failed", error: "git checkout failed" }));

    expect(row.state).toBe("failed");
    expect(row.error).toBe("git checkout failed");
    expect(row.summary).toBeUndefined();
  });

  it("keeps the comment an earlier pass posted on the PR", () => {
    let row = applyEvent(emptyRow("r1"), outcome({ state: "done", summary: "shipped the thing" }));
    row = applyEvent(row, outcome({ ts: 2, state: "failed", error: "git checkout failed" }));

    expect(row.outcomes).toEqual([
      { ts: 1, state: "done", summary: "shipped the thing" },
      { ts: 2, state: "failed", error: "git checkout failed" },
    ]);
  });

  it("drops a previous error when the latest pass succeeded", () => {
    let row = applyEvent(emptyRow("r1"), outcome({ state: "failed", error: "boom" }));
    row = applyEvent(row, outcome({ ts: 2, state: "responded", summary: "addressed feedback" }));

    expect(row.state).toBe("responded");
    expect(row.summary).toBe("addressed feedback");
    expect(row.error).toBeUndefined();
    expect(row.outcomes?.[0]).toMatchObject({ state: "failed", error: "boom" });
  });

  it("records history oldest first, so the newest is last", () => {
    let row = applyEvent(emptyRow("r1"), outcome({ ts: 1, state: "done", summary: "first" }));
    row = applyEvent(row, outcome({ ts: 2, state: "responded", summary: "second" }));
    row = applyEvent(row, outcome({ ts: 3, state: "failed", error: "third" }));

    expect(row.outcomes?.map((o) => o.state)).toEqual(["done", "responded", "failed"]);
    expect(row.state).toBe("failed");
  });

  it("leaves a single run's summary exactly as it was, with one history entry", () => {
    const row = applyEvent(emptyRow("r1"), outcome({ summary: "shipped the thing" }));
    expect(row).toMatchObject({ state: "done", summary: "shipped the thing" });
    expect(row.error).toBeUndefined();
    expect(row.outcomes).toHaveLength(1);
  });

  it("says nothing current rather than something stale when an outcome carries neither", () => {
    let row = applyEvent(emptyRow("r1"), outcome({ state: "done", summary: "shipped" }));
    row = applyEvent(row, outcome({ ts: 2, state: "noop" }));

    expect(row.state).toBe("noop");
    expect(row.summary).toBeUndefined();
    expect(row.error).toBeUndefined();
    // Still recoverable from history.
    expect(row.outcomes?.[0]).toMatchObject({ summary: "shipped" });
  });

  it("tolerates a row stored before history existed", () => {
    const legacy = { ...emptyRow("r1"), state: "done", summary: "from an older ghostrail" };
    // biome-ignore lint/performance/noDelete: reproducing a row written before the field existed
    delete (legacy as { outcomes?: unknown }).outcomes;

    const row = applyEvent(legacy, outcome({ ts: 5, state: "failed", error: "boom" }));
    expect(row.outcomes).toEqual([{ ts: 5, state: "failed", error: "boom" }]);
    expect(row.state).toBe("failed");
  });

  it("clears stale failureKind when a subsequent outcome omits failureKind", () => {
    let row = applyEvent(
      emptyRow("r1"),
      outcome({ ts: 1, state: "failed", error: "gate red", failureKind: "persistent" }),
    );
    expect(row.failureKind).toBe("persistent");

    row = applyEvent(row, outcome({ ts: 2, state: "done", summary: "fixed on retry" }));
    expect(row.state).toBe("done");
    expect(row.failureKind).toBeUndefined();
  });
});

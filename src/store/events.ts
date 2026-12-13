/**
 * How a "failed" outcome should be weighed when deciding whether to retry: a
 * `persistent` failure (a red gate, or the agent reporting one) means the
 * agent's own work was wrong and a retry is likely to repeat it; a `transient`
 * one (a provisioning error, a timeout) may just be flakiness and is worth a
 * cheaper allowance. See `loop/retry.ts`.
 */
export type FailureKind = "transient" | "persistent";

/**
 * The append-only event is the source of truth (research Appendix C). A run row
 * is a fold over its events, so a crashed mid-stage run still leaves a trail and
 * the row is always rebuildable. `ts` is an epoch-millis timestamp stamped by
 * the emitter.
 */
export type RunEvent =
  | {
      type: "claimed";
      runId: string;
      ts: number;
      itemId: string;
      title?: string;
      kind?: string;
      /** The tracker item's URL (or, for a respond pass, the PR it responded to). */
      url?: string;
    }
  | { type: "provisioned"; runId: string; ts: number; backend: string; branch: string }
  | {
      type: "agent_finished";
      runId: string;
      ts: number;
      status: string;
      costUsd?: number;
      tokensIn?: number;
      tokensOut?: number;
    }
  | {
      type: "gate_step";
      runId: string;
      ts: number;
      name: string;
      exitCode: number;
      durationMs: number;
      stdout?: string;
      stderr?: string;
    }
  | { type: "pr_opened"; runId: string; ts: number; prNumber: number; prUrl: string }
  | { type: "artifact"; runId: string; ts: number; name: string; hash: string }
  | {
      type: "outcome";
      runId: string;
      ts: number;
      state: string;
      error?: string;
      summary?: string;
      /** Set only when `state` is "failed"; see {@link FailureKind}. */
      failureKind?: FailureKind;
    };

/** A sink the loop emits run events to. A no-op sink means "don't record". */
export interface EventSink {
  emit(event: RunEvent): Promise<void>;
}

/**
 * Emit an event to a sink if one is present, swallowing whatever it throws.
 *
 * Shared by every caller that emits run events (the fix loop, the respond
 * pass) so recording a run's history is never allowed to be the reason the
 * run itself fails: a store that is briefly unwritable should cost a row, not
 * a result.
 */
export async function emitEvent(sink: EventSink | undefined, event: RunEvent): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.emit(event);
  } catch {
    // recording is best-effort
  }
}

/**
 * One pass's completed account of itself, kept after a later pass supersedes
 * it. The row's `state`, `summary`, and `error` are always the newest pass's;
 * this is what the earlier ones said, so answering review feedback three times
 * reads as one item with a history rather than losing everything but the last
 * word (TJ-1676).
 */
export interface OutcomeEntry {
  ts: number;
  state: string;
  summary?: string;
  error?: string;
}

export interface GateStepRow {
  name: string;
  exitCode: number;
  durationMs: number;
  stdout?: string;
  stderr?: string;
}

export interface ArtifactRef {
  name: string;
  hash: string;
}

/** The current run-row schema version, so stored rows can be migrated later. */
export const ROW_SCHEMA_VERSION = 1;

/** A run row: the folded, board-renderable view of one run's events. */
export interface RunRow {
  schemaVersion: number;
  runId: string;
  itemId?: string;
  title?: string;
  kind?: string;
  /** The tracker item's URL (or, for a respond pass, the PR it responded to). */
  url?: string;
  backend?: string;
  branch?: string;
  /** Final outcome state (done/blocked/failed/noop/skipped), once known. */
  state?: string;
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  gate: GateStepRow[];
  prNumber?: number;
  prUrl?: string;
  error?: string;
  /** The completion comment: blocked questions, a noop's reason, or a done run's summary. */
  summary?: string;
  /** Set only when `state` is "failed"; see {@link FailureKind}. */
  failureKind?: FailureKind;
  /**
   * Every outcome this row has seen, oldest first, including the current one.
   * Optional because rows written before this existed do not carry it.
   */
  outcomes?: OutcomeEntry[];
  artifacts: ArtifactRef[];
  /** Epoch millis of the first and last events seen. */
  startedAt?: number;
  finishedAt?: number;
  /** Number of events folded into this row. */
  events: number;
}

/** An empty row for a run id, before any event is applied. */
export function emptyRow(runId: string): RunRow {
  return { schemaVersion: ROW_SCHEMA_VERSION, runId, gate: [], artifacts: [], events: 0 };
}

/**
 * The word every view uses for a run that has not yet reached a terminal
 * `outcome` state. One shared constant so the board and the dashboard cannot
 * spell the same idea two different ways.
 */
export const IN_PROGRESS_STATE = "in-progress";

/** The state to show for a run row: its terminal state, or the in-progress fallback. */
export function displayState(state: string | undefined): string {
  return state ?? IN_PROGRESS_STATE;
}

/**
 * The `kind` a triage row carries (`src/triage/engine.ts` sets it), so any
 * view can tell a triage pass's row apart from a fix-loop or respond row. The
 * fix loop and respond set no kind, so an absent one keeps meaning "fix loop".
 *
 * Lives here, alongside `IN_PROGRESS_STATE`, rather than in
 * `src/triage/engine.ts` where it is set: a caller that only wants the
 * vocabulary (`needsAction`, below) should not have to import triage's whole
 * execution graph — the backend, the agent, the source — for one string.
 * `src/triage/engine.ts` re-exports this binding, so nothing that already
 * imports it from there changes.
 */
export const TRIAGE_RUN_KIND = "triage";

/** `RunRow.kind` value for runs emitted by the `ghostrail learn` self-improvement pass. */
export const LEARN_RUN_KIND = "learn";

/**
 * Whether a run row is something a person should look at right now: an open
 * PR ready for review or merge, a triage split waiting for someone to assign
 * a sub-issue, or a row where an automated pass gave up and handed the item
 * back (blocked, failed, or — outside triage — a noop, which the fix loop and
 * respond both treat as "give it to a person" rather than a failure).
 *
 * False for:
 * - a row with no terminal state yet (still in progress)
 * - `"skipped"`: nothing was done, and the next tick retries it on its own
 * - a triage or learn row's `"noop"`: the pass looked and decided no split or
 *   instruction change was needed, which completes normally without handing
 *   anything back
 *
 * See `specs/review-needs-action.spec.md` for the full state-by-kind table
 * this implements.
 */
export function needsAction(row: Pick<RunRow, "state" | "kind">): boolean {
  if (row.state === undefined) return false;
  if (row.state === "skipped") return false;
  if ((row.kind === TRIAGE_RUN_KIND || row.kind === LEARN_RUN_KIND) && row.state === "noop") {
    return false;
  }
  return true;
}

/**
 * Apply one event to a run row, returning the updated row (does not mutate the
 * input). `startedAt` tracks the earliest `ts`, `finishedAt` the latest, and
 * `events` counts applications. Later same-kind fields overwrite earlier ones;
 * gate steps and artifacts accumulate in arrival order.
 */
export function applyEvent(row: RunRow, event: RunEvent): RunRow {
  const next: RunRow = {
    ...row,
    events: row.events + 1,
    startedAt: row.startedAt === undefined ? event.ts : Math.min(row.startedAt, event.ts),
    finishedAt: row.finishedAt === undefined ? event.ts : Math.max(row.finishedAt, event.ts),
    gate: [...row.gate],
    artifacts: [...row.artifacts],
  };

  switch (event.type) {
    case "claimed":
      next.itemId = event.itemId;
      if (event.title !== undefined) next.title = event.title;
      if (event.kind !== undefined) next.kind = event.kind;
      if (event.url !== undefined) next.url = event.url;
      break;
    case "provisioned":
      next.backend = event.backend;
      next.branch = event.branch;
      break;
    case "agent_finished":
      // Accumulated, not overwritten. A fix-loop or triage run emits exactly
      // one of these, so adding to an absent total yields the same number it
      // always did. A respond pass continuing an item's row (TJ-1665) emits
      // another, and the row should then say what the item has cost in total
      // rather than what its most recent agent run cost.
      if (event.costUsd !== undefined) next.costUsd = (next.costUsd ?? 0) + event.costUsd;
      if (event.tokensIn !== undefined) next.tokensIn = (next.tokensIn ?? 0) + event.tokensIn;
      if (event.tokensOut !== undefined) next.tokensOut = (next.tokensOut ?? 0) + event.tokensOut;
      break;
    case "gate_step":
      next.gate.push({
        name: event.name,
        exitCode: event.exitCode,
        durationMs: event.durationMs,
        ...(event.stdout === undefined ? {} : { stdout: event.stdout }),
        ...(event.stderr === undefined ? {} : { stderr: event.stderr }),
      });
      break;
    case "pr_opened":
      next.prNumber = event.prNumber;
      next.prUrl = event.prUrl;
      break;
    case "artifact":
      next.artifacts.push({ name: event.name, hash: event.hash });
      break;
    case "outcome":
      // The row's state, summary, and error are always the newest pass's, so a
      // later outcome replaces them rather than layering onto them: leaving the
      // previous pass's success summary beside a new failure's error made the
      // row claim both at once (TJ-1676).
      //
      // Replaced, not discarded. What each pass said is kept in `outcomes`, so
      // a row a later pass continues (TJ-1665) still carries the comment the
      // earlier pass posted on the PR.
      next.outcomes = [
        ...(row.outcomes ?? []),
        {
          ts: event.ts,
          state: event.state,
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          ...(event.error === undefined ? {} : { error: event.error }),
        },
      ];
      next.state = event.state;
      next.summary = event.summary;
      next.error = event.error;
      next.failureKind = event.failureKind;
      break;
  }
  return next;
}

/** Fold a run's events (in order) into its row. */
export function foldRun(runId: string, events: readonly RunEvent[]): RunRow {
  return events.reduce(applyEvent, emptyRow(runId));
}

import type { FailureKind } from "../store/events.js";
import type { GateResult } from "./ports.js";

/**
 * Terminal state of a single item's run.
 * - `done` — gate passed (or no gate) and the item was routed to a PR.
 * - `blocked` — the agent hit a decision; questions posted, item handed back.
 * - `failed` — the agent failed, the gate went red, or an error was thrown.
 * - `noop` — the agent made no change.
 * - `skipped` — the claim was lost to another run; nothing was done.
 * - `abandoned` — too many prior failures (see `loop/retry.ts`); the item was
 *   not retried and was handed to a human instead of the agent running again.
 */
export type RunState = "done" | "blocked" | "failed" | "noop" | "skipped" | "abandoned";

/** What happened to one work item during a tick. */
export interface RunResult {
  itemId: string;
  state: RunState;
  prUrl?: string;
  gate?: GateResult;
  summary?: string;
  error?: string;
  /** Set only when `state` is "failed"; see {@link FailureKind}. */
  failureKind?: FailureKind;
}

/** The result of a whole tick. */
export interface TickResult {
  /** False when the global lock was already held, so nothing ran. */
  lockAcquired: boolean;
  results: RunResult[];
}

import type { GateResult } from "./ports.js";

/**
 * Terminal state of a single item's run.
 * - `done` — gate passed (or no gate) and the item was routed to a PR.
 * - `blocked` — the agent hit a decision; questions posted, item handed back.
 * - `failed` — the agent failed, the gate went red, or an error was thrown.
 * - `noop` — the agent made no change.
 * - `skipped` — the claim was lost to another run; nothing was done.
 */
export type RunState = "done" | "blocked" | "failed" | "noop" | "skipped";

/** What happened to one work item during a tick. */
export interface RunResult {
  itemId: string;
  state: RunState;
  prUrl?: string;
  gate?: GateResult;
  summary?: string;
  error?: string;
}

/** The result of a whole tick. */
export interface TickResult {
  /** False when the global lock was already held, so nothing ran. */
  lockAcquired: boolean;
  results: RunResult[];
}

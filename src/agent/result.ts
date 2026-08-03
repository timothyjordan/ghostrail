import type { AgentOutcome } from "../loop/ports.js";

/**
 * Parse the result document the agent writes at the end of a run into an
 * {@link AgentOutcome}. The document is JSON with a `status` of `done`,
 * `blocked`, `failed`, or `noop`:
 * - `done` requires a string `summary` (missing/empty becomes "").
 * - `blocked` requires a string `questions`.
 * - `failed` requires a string `error`.
 * - `noop` needs nothing else.
 *
 * Anything unparseable, missing a valid `status`, or missing the field its
 * status requires is reported as a `failed` outcome describing the problem, so a
 * malformed result never crashes the loop.
 */
export function parseAgentResult(raw: string): AgentOutcome {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "failed", error: "agent result was not valid JSON" };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { status: "failed", error: "agent result was not a JSON object" };
  }

  const record = value as Record<string, unknown>;
  const status = record.status;

  switch (status) {
    case "done":
      return { status: "done", summary: asString(record.summary) };
    case "noop":
      return { status: "noop" };
    case "blocked": {
      const questions = record.questions;
      if (typeof questions !== "string" || questions.length === 0) {
        return { status: "failed", error: "agent result 'blocked' is missing 'questions'" };
      }
      return { status: "blocked", questions };
    }
    case "failed": {
      const error = record.error;
      if (typeof error !== "string" || error.length === 0) {
        return { status: "failed", error: "agent reported failure without an 'error' message" };
      }
      return { status: "failed", error };
    }
    default:
      return {
        status: "failed",
        error: `agent result had an unknown status: ${JSON.stringify(status)}`,
      };
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

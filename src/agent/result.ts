import type { AgentOutcome } from "../loop/ports.js";

/**
 * Parse the result document the agent writes at the end of a run into an
 * {@link AgentOutcome}. The document is JSON with a `status` of `done`,
 * `blocked`, `failed`, or `noop`:
 * - `done` requires a string `summary` (missing/empty becomes ""), and may
 *   carry an optional `testPlan`.
 * - `blocked` requires a string `questions`.
 * - `failed` requires a string `error`.
 * - `noop` needs nothing else, and may carry a `reason` explaining why.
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
    case "done": {
      // An optional conventional-commit type (feat/fix/docs/refactor/chore/...),
      // lowercased word chars only; ignored if malformed.
      const rawType = record.type;
      const type =
        typeof rawType === "string" && /^[a-z]+$/.test(rawType.trim().toLowerCase())
          ? rawType.trim().toLowerCase()
          : undefined;
      // Optional, and blank counts as absent: the PR body omits the whole
      // section rather than heading an empty one.
      const rawPlan = record.testPlan;
      const testPlan =
        typeof rawPlan === "string" && rawPlan.trim().length > 0 ? rawPlan.trim() : undefined;
      return {
        status: "done",
        summary: asString(record.summary),
        ...(type === undefined ? {} : { type }),
        ...(testPlan === undefined ? {} : { testPlan }),
      };
    }
    case "noop": {
      // Optional: a noop that explains itself is the difference between "the
      // work was already done" and an operator guessing. Absent is still valid.
      const reason = record.reason;
      return {
        status: "noop",
        ...(typeof reason === "string" && reason.trim().length > 0
          ? { reason: reason.trim() }
          : {}),
      };
    }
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

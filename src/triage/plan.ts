/**
 * The triage agent's output contract. It writes a JSON plan to a file in the
 * workspace; ghostrail parses and validates it here, then applies it through the
 * {@link TriageSource}. The agent never mutates the tracker directly.
 */

/** Maximum number of sub-issues a single triage split plan may propose. */
export const MAX_TRIAGE_SUB_ISSUES = 20;

/** One proposed sub-issue in a split plan. */
export interface SubIssuePlan {
  title: string;
  description?: string;
  /**
   * Indices (into the same `subIssues` array) of earlier sub-issues that must be
   * done first. Each index must be a non-negative integer strictly less than
   * this sub-issue's own index (dependencies point backward, so no cycles).
   */
  dependsOn?: number[];
}

/** A validated triage plan: either split the parent, or leave it as atomic. */
export type TriagePlan =
  | { status: "split"; reason?: string; subIssues: SubIssuePlan[] }
  | { status: "noop"; reason?: string };

/** The result of parsing a plan: the plan, or a validation error. */
export type ParsedPlan = TriagePlan | { status: "invalid"; error: string };

function invalid(error: string): ParsedPlan {
  return { status: "invalid", error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate one sub-issue at position `index`; return its normalized form or an error message. */
function parseSubIssue(raw: unknown, index: number): SubIssuePlan | string {
  if (!isRecord(raw)) return `subIssues[${index}] must be an object`;
  const { title, description, dependsOn } = raw;
  if (typeof title !== "string" || title.trim().length === 0) {
    return `subIssues[${index}].title must be a non-empty string`;
  }
  const out: SubIssuePlan = { title };
  if (description !== undefined) {
    if (typeof description !== "string") return `subIssues[${index}].description must be a string`;
    out.description = description;
  }
  if (dependsOn !== undefined) {
    if (!Array.isArray(dependsOn)) return `subIssues[${index}].dependsOn must be an array`;
    for (const dep of dependsOn) {
      if (!Number.isInteger(dep) || dep < 0 || dep >= index) {
        return `subIssues[${index}].dependsOn must be earlier indices (0..${index - 1})`;
      }
    }
    out.dependsOn = [...new Set(dependsOn as number[])];
  }
  return out;
}

/**
 * Parse and validate the raw plan JSON the agent wrote. A `split` plan needs a
 * non-empty `subIssues` array of `{ title, description?, dependsOn? }`; a `noop`
 * plan needs nothing else. Anything malformed yields `{ status: "invalid" }`.
 */
export function parseTriagePlan(raw: string): ParsedPlan {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return invalid(`not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(value)) return invalid("plan must be a JSON object");

  const { status, reason } = value;
  if (reason !== undefined && typeof reason !== "string") return invalid("reason must be a string");
  const reasonField = reason === undefined ? {} : { reason: reason as string };

  if (status === "noop") return { status: "noop", ...reasonField };

  if (status === "split") {
    const { subIssues } = value;
    if (!Array.isArray(subIssues) || subIssues.length === 0) {
      return invalid('a "split" plan needs a non-empty subIssues array');
    }
    if (subIssues.length > MAX_TRIAGE_SUB_ISSUES) {
      return invalid(
        `a "split" plan may have at most ${MAX_TRIAGE_SUB_ISSUES} subIssues (got ${subIssues.length})`,
      );
    }
    const parsed: SubIssuePlan[] = [];
    for (let i = 0; i < subIssues.length; i++) {
      const result = parseSubIssue(subIssues[i], i);
      if (typeof result === "string") return invalid(result);
      parsed.push(result);
    }
    return { status: "split", subIssues: parsed, ...reasonField };
  }

  return invalid('status must be "split" or "noop"');
}

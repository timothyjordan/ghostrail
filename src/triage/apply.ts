import type { Logger, TriageSource, WorkItem } from "../loop/ports.js";
import type { TriagePlan } from "./plan.js";

/** The outcome of applying a triage plan to a parent issue. */
export interface TriageResult {
  itemId: string;
  state: "split" | "noop" | "failed";
  /** Identifiers of the created sub-issues (split only). */
  createdIds?: string[];
  error?: string;
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function subIssueSpec(
  title: string,
  description?: string,
): { title: string; description?: string } {
  return description === undefined ? { title } : { title, description };
}

/**
 * Apply a validated triage plan through the source. For a split: create each
 * sub-issue (in order, unassigned), wire up the blocked-by links declared by
 * `dependsOn`, comment a summary on the parent, and mark the parent decomposed
 * (unassigned, out of the triage queue). For a noop: comment and mark it handled.
 *
 * Sub-issues are created unassigned on purpose: a human approves each by
 * assigning it to the factory bot, which drops it into the fix queue.
 */
export async function applyTriagePlan(
  source: TriageSource,
  parent: WorkItem,
  plan: TriagePlan,
  logger: Logger = nullLogger,
): Promise<TriageResult> {
  if (plan.status === "noop") {
    await source.comment(parent, `Triage: no split needed.${plan.reason ? ` ${plan.reason}` : ""}`);
    await source.markDecomposed(parent);
    logger.info(`${parent.id}: triage noop`);
    return { itemId: parent.id, state: "noop" };
  }

  const created: WorkItem[] = [];
  for (const spec of plan.subIssues) {
    created.push(await source.createSubIssue(parent, subIssueSpec(spec.title, spec.description)));
  }

  for (let i = 0; i < plan.subIssues.length; i++) {
    const blocked = created[i];
    const deps = plan.subIssues[i]?.dependsOn ?? [];
    if (blocked === undefined) continue;
    for (const dep of deps) {
      const blocker = created[dep];
      if (blocker !== undefined) await source.linkBlockedBy(blocked, blocker);
    }
  }

  const list = created.map((sub, i) => `- ${sub.id}: ${plan.subIssues[i]?.title ?? ""}`).join("\n");
  await source.comment(
    parent,
    `Triage: split into ${created.length} sub-issue(s).${plan.reason ? ` ${plan.reason}` : ""}\n\n${list}\n\nAssign one to the factory bot to start work.`,
  );
  await source.markDecomposed(parent);
  logger.info(`${parent.id}: triage split into ${created.length}`);
  return { itemId: parent.id, state: "split", createdIds: created.map((sub) => sub.id) };
}

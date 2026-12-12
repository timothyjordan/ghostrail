import type { Logger, TriageSource, WorkItem } from "../loop/ports.js";
import { redactSecrets } from "../secrets/redact.js";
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

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

function subIssueSpec(
  title: string,
  description?: string,
): { title: string; description?: string } {
  return description === undefined ? { title } : { title, description };
}

/** True when a `linkBlockedBy` error indicates the relation already exists. */
function isDuplicateRelationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already exists|duplicate|relation already/i.test(message);
}

/**
 * Apply a validated triage plan through the source. For a split: create each
 * sub-issue (in order, unassigned), wire up the blocked-by links declared by
 * `dependsOn`, comment a summary on the parent, and mark the parent decomposed
 * (unassigned, out of the triage queue). For a noop: comment and mark it handled.
 *
 * Sub-issues are created unassigned on purpose: a human approves each by
 * assigning it to the factory bot, which drops it into the fix queue.
 *
 * **Resumable.** A previous run that died partway leaves real sub-issues behind,
 * so the plan is matched against the parent's existing children by title and
 * reuses them rather than creating duplicates. Blocked-by links are always
 * applied on retry (even when both endpoints already existed, in case the
 * earlier run failed before linking them), treating duplicate-relation errors
 * as idempotent success. The parent is marked decomposed last, so an
 * interrupted run leaves it in the triage queue to be retried.
 */
export async function applyTriagePlan(
  source: TriageSource,
  parent: WorkItem,
  plan: TriagePlan,
  logger: Logger = nullLogger,
  secrets?: readonly string[],
): Promise<TriageResult> {
  if (plan.status === "noop") {
    const reason = plan.reason ? redact(plan.reason, secrets) : undefined;
    await source.comment(parent, `Triage: no split needed.${reason ? ` ${reason}` : ""}`);
    await source.markDecomposed(parent);
    logger.info(`${parent.id}: triage noop`);
    return { itemId: parent.id, state: "noop" };
  }

  // Index the parent's existing children by title so a retry reuses them.
  const existing = new Map<string, WorkItem>();
  for (const child of await source.listSubIssues(parent)) {
    const key = child.title.trim();
    if (!existing.has(key)) existing.set(key, child);
  }

  const created: WorkItem[] = [];
  const titles: string[] = [];
  let reused = 0;
  for (const spec of plan.subIssues) {
    const title = redact(spec.title, secrets);
    const description =
      spec.description === undefined ? undefined : redact(spec.description, secrets);
    titles.push(title);
    const match = existing.get(title.trim());
    if (match !== undefined) {
      created.push(match);
      reused++;
      continue;
    }
    created.push(await source.createSubIssue(parent, subIssueSpec(title, description)));
  }

  for (let i = 0; i < plan.subIssues.length; i++) {
    const blocked = created[i];
    const deps = plan.subIssues[i]?.dependsOn ?? [];
    if (blocked === undefined) continue;
    for (const dep of deps) {
      const blocker = created[dep];
      if (blocker === undefined) continue;
      try {
        await source.linkBlockedBy(blocked, blocker);
      } catch (error) {
        if (!isDuplicateRelationError(error)) throw error;
      }
    }
  }

  const list = created.map((sub, i) => `- ${sub.id}: ${titles[i] ?? ""}`).join("\n");
  const reason = plan.reason ? redact(plan.reason, secrets) : undefined;
  await source.comment(
    parent,
    `Triage: split into ${created.length} sub-issue(s).${reason ? ` ${reason}` : ""}\n\n${list}\n\nAssign one to the factory bot to start work.`,
  );
  await source.markDecomposed(parent);
  logger.info(
    `${parent.id}: triage split into ${created.length}${reused > 0 ? ` (${reused} reused)` : ""}`,
  );
  return { itemId: parent.id, state: "split", createdIds: created.map((sub) => sub.id) };
}

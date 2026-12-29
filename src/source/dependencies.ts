import type { AssigneeFilter, EligibleFilter } from "../config/schema.js";
import { isCycleChild, issueText, parseRecurrence } from "../loop/recurrence.js";

/**
 * Epics and dependencies (TJ-1638): once an epic (an issue with children)
 * carries the factory's label(s), its children become workable in their own
 * right, gated by the `blocks` relations triage already records
 * (`src/triage/apply.ts`). See `specs/epic-dependencies.spec.md`.
 *
 * Every function here is pure and driven off already-fetched GraphQL data, so
 * it is testable without a network or a fake Linear server.
 */

const DONE_STATE_TYPES = new Set(["completed", "canceled"]);

/** A blocking issue, resolved to just what dependency gating needs. */
export interface BlockerRef {
  identifier: string;
  /** Whether the blocker's workflow state is `completed` or `canceled`. */
  done: boolean;
  /** Whether the blocker itself carries the eligible label(s), directly or via its parent. */
  inScope: boolean;
}

/** A child issue (Linear sub-issue) of a root, as fetched for dependency gating. */
export interface DependencyChild {
  id: string;
  identifier: string;
  title: string;
  url?: string;
  description?: string;
  labels?: string[];
  stateName?: string;
  stateType?: string;
  /** `null` when unassigned, `undefined` when the field was absent from the payload. */
  assigneeId?: string | null;
  assigneeEmail?: string;
  blockers: BlockerRef[];
}

/** A top-level issue matching the eligible filter, with its children and blockers. */
export interface DependencyRoot {
  id: string;
  identifier: string;
  title: string;
  url?: string;
  description?: string;
  projectId?: string;
  labels?: string[];
  blockers: BlockerRef[];
  children: DependencyChild[];
}

/** The minimal shape `resolveEpicDependencies` returns per workable/blocked item. */
export interface DependencyItem {
  identifier: string;
  title: string;
  url?: string;
  description?: string;
}

export interface OutOfScopeBlock {
  item: DependencyItem;
  blockerIdentifier: string;
}

export interface DependencyDiscovery {
  /** Items ready to run now, in discovery order. */
  workable: DependencyItem[];
  /** Items withheld because an incomplete blocker is outside the factory's scope. */
  blockedOutOfScope: OutOfScopeBlock[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function parseLabelNames(raw: unknown): string[] {
  if (!isRecord(raw)) return [];
  const nodes = raw.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: string[] = [];
  for (const node of nodes) {
    const name = isRecord(node) ? node.name : undefined;
    if (typeof name === "string") out.push(name);
  }
  return out;
}

/** Whether `labels` carries every name in `required` (vacuously true when `required` is empty). */
export function hasAllLabels(labels: string[], required: string[]): boolean {
  return required.every((name) => labels.includes(name));
}

/** True when `labels` carries any label in `excluded` (case-insensitive). */
export function hasExcludedLabel(
  labels: readonly string[] | undefined,
  excluded: readonly string[] | undefined,
): boolean {
  if (
    labels === undefined ||
    labels.length === 0 ||
    excluded === undefined ||
    excluded.length === 0
  ) {
    return false;
  }
  const excludedLower = new Set(excluded.map((name) => name.toLowerCase()));
  return labels.some((name) => excludedLower.has(name.toLowerCase()));
}

/**
 * The relation type that means "the issue on the other side blocks this one".
 * `ELIGIBLE_ISSUES_QUERY` cannot ask the server for only these (the connection
 * takes no filter), so the selection is narrowed here instead.
 */
const BLOCKS_RELATION_TYPE = "blocks";

function parseBlockerRefs(raw: unknown, required: string[]): BlockerRef[] {
  if (!isRecord(raw)) return [];
  const nodes = raw.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: BlockerRef[] = [];
  for (const node of nodes) {
    if (!isRecord(node) || !isRecord(node.issue)) continue;
    // Strict on purpose: only a relation that says it is a `blocks` relation
    // blocks anything. A node with no type is not assumed to be one, because
    // guessing wrong here stalls an item behind a merely `related` issue.
    if (node.type !== BLOCKS_RELATION_TYPE) continue;
    const issue = node.issue;
    const { identifier } = issue;
    if (typeof identifier !== "string") continue;
    const stateType = isRecord(issue.state) ? issue.state.type : undefined;
    const done = typeof stateType === "string" && DONE_STATE_TYPES.has(stateType);
    const ownLabels = parseLabelNames(issue.labels);
    const parent = issue.parent;
    const parentLabels = isRecord(parent) ? parseLabelNames(parent.labels) : undefined;
    const inScope =
      hasAllLabels(ownLabels, required) ||
      (parentLabels !== undefined && hasAllLabels(parentLabels, required));
    out.push({ identifier, done, inScope });
  }
  return out;
}

function parseDependencyChild(raw: unknown, required: string[]): DependencyChild | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, identifier, title, url, description } = raw;
  if (typeof id !== "string" || typeof identifier !== "string" || typeof title !== "string") {
    return undefined;
  }
  const state = raw.state;
  const stateName = isRecord(state) && typeof state.name === "string" ? state.name : undefined;
  const stateType = isRecord(state) && typeof state.type === "string" ? state.type : undefined;
  const assignee = raw.assignee;
  const assigneeId =
    assignee === null
      ? null
      : isRecord(assignee) && typeof assignee.id === "string"
        ? assignee.id
        : undefined;
  const assigneeEmail =
    isRecord(assignee) && typeof assignee.email === "string" ? assignee.email : undefined;
  const labels = raw.labels === undefined ? undefined : parseLabelNames(raw.labels);
  return {
    id,
    identifier,
    title,
    ...(typeof url === "string" ? { url } : {}),
    ...(typeof description === "string" && description.trim().length > 0
      ? { description: description.trim() }
      : {}),
    ...(labels === undefined ? {} : { labels }),
    ...(stateName === undefined ? {} : { stateName }),
    ...(stateType === undefined ? {} : { stateType }),
    ...(assigneeId === undefined ? {} : { assigneeId }),
    ...(assigneeEmail === undefined ? {} : { assigneeEmail }),
    blockers: parseBlockerRefs(raw.inverseRelations, required),
  };
}

function parseDependencyRoot(raw: unknown, required: string[]): DependencyRoot | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, identifier, title, url, description } = raw;
  if (typeof id !== "string" || typeof identifier !== "string" || typeof title !== "string") {
    return undefined;
  }
  const childNodes = isRecord(raw.children) ? raw.children.nodes : undefined;
  const children: DependencyChild[] = [];
  if (Array.isArray(childNodes)) {
    for (const node of childNodes) {
      const child = parseDependencyChild(node, required);
      if (child !== undefined) children.push(child);
    }
  }
  const labels = raw.labels === undefined ? undefined : parseLabelNames(raw.labels);
  const project = raw.project;
  const projectId =
    isRecord(project) && typeof project.id === "string" && project.id.length > 0
      ? project.id
      : undefined;
  return {
    id,
    identifier,
    title,
    ...(typeof url === "string" ? { url } : {}),
    ...(typeof description === "string" && description.trim().length > 0
      ? { description: description.trim() }
      : {}),
    ...(projectId === undefined ? {} : { projectId }),
    ...(labels === undefined ? {} : { labels }),
    blockers: parseBlockerRefs(raw.inverseRelations, required),
    children,
  };
}

/**
 * Parse the `issues.nodes` payload from `ELIGIBLE_ISSUES_QUERY` into roots with
 * their children and blockers. `required` is `[source].eligible.labels`, used
 * to decide whether each blocker is in the factory's scope. Malformed nodes are
 * skipped rather than thrown on: this is external data.
 */
export function parseDependencyRoots(
  data: Record<string, unknown>,
  required: string[],
): DependencyRoot[] {
  if (!isRecord(data)) return [];
  const issues = data.issues;
  const nodes = isRecord(issues) && Array.isArray(issues.nodes) ? issues.nodes : [];
  const out: DependencyRoot[] = [];
  for (const node of nodes) {
    const root = parseDependencyRoot(node, required);
    if (root !== undefined) out.push(root);
  }
  return out;
}

/** Whether `assigneeId`/`assigneeEmail` satisfies an `EligibleFilter.assignee` constraint. */
function matchesAssignee(
  assigneeId: string | null | undefined,
  assigneeEmail: string | undefined,
  assignee: AssigneeFilter | undefined,
  viewerId: string | undefined,
): boolean {
  if (assignee === undefined) return true;
  if (assignee === "unassigned") return assigneeId === null || assigneeId === undefined;
  if (assignee === "me") return viewerId !== undefined && assigneeId === viewerId;
  if (assignee.includes("@")) return assigneeEmail === assignee;
  return assigneeId === assignee;
}

/**
 * Whether a child qualifies as a candidate: not already done, and matching the
 * `state`/`assignee` constraints the top-level query would have applied to a
 * root (the children connection isn't itself filtered by Linear).
 */
function childMatchesEligibility(
  child: DependencyChild,
  eligible: EligibleFilter,
  viewerId: string | undefined,
): boolean {
  if (child.stateType !== undefined && DONE_STATE_TYPES.has(child.stateType)) return false;
  if (eligible.state !== undefined && child.stateName !== eligible.state) return false;
  if (hasExcludedLabel(child.labels, eligible.excludeLabels)) return false;
  return matchesAssignee(child.assigneeId, child.assigneeEmail, eligible.assignee, viewerId);
}

export interface BlockerVerdict {
  ready: boolean;
  /** Set when blocked by something out of scope: that blocker's identifier. */
  blockedBy?: string;
  outOfScope: boolean;
}

/**
 * Decide readiness from a candidate's blockers alone. Ready when every blocker
 * is done. Otherwise: an incomplete out-of-scope blocker always wins (it is the
 * hard-stop case), even alongside incomplete in-scope blockers; with only
 * incomplete in-scope blockers, the candidate is quietly not ready yet.
 */
export function resolveBlockers(blockers: BlockerRef[]): BlockerVerdict {
  const incomplete = blockers.filter((blocker) => !blocker.done);
  if (incomplete.length === 0) return { ready: true, outOfScope: false };
  const outOfScope = incomplete.find((blocker) => !blocker.inScope);
  if (outOfScope !== undefined) {
    return { ready: false, blockedBy: outOfScope.identifier, outOfScope: true };
  }
  return { ready: false, outOfScope: false };
}

function toDependencyItem(source: {
  identifier: string;
  title: string;
  url?: string;
  description?: string;
}): DependencyItem {
  return {
    identifier: source.identifier,
    title: source.title,
    ...(source.url === undefined ? {} : { url: source.url }),
    ...(source.description === undefined ? {} : { description: source.description }),
  };
}

/**
 * Decide, per root, what's workable now and what's blocked on an out-of-scope
 * dependency. A root with no children is a plain candidate on its own blockers.
 * A root with children is an epic: it is never itself workable, and each
 * eligible child (state/assignee-matching, not already done) is gated on its
 * own blockers instead.
 */
export function resolveEpicDependencies(
  roots: DependencyRoot[],
  eligible: EligibleFilter,
  viewerId?: string,
): DependencyDiscovery {
  const workable: DependencyItem[] = [];
  const blockedOutOfScope: OutOfScopeBlock[] = [];

  const place = (item: DependencyItem, blockers: BlockerRef[]): void => {
    const verdict = resolveBlockers(blockers);
    if (verdict.ready) {
      workable.push(item);
    } else if (verdict.blockedBy !== undefined) {
      blockedOutOfScope.push({ item, blockerIdentifier: verdict.blockedBy });
    }
    // Otherwise: waiting on in-scope work still in flight. Say nothing; a later
    // tick re-evaluates once the blocker completes.
  };

  for (const root of roots) {
    if (hasExcludedLabel(root.labels, eligible.excludeLabels)) continue;
    if (isCycleChild(root)) continue;
    const isRecurringParent = parseRecurrence(issueText(root)) !== undefined;
    if (root.children.length === 0 || isRecurringParent) {
      place(toDependencyItem(root), root.blockers);
      continue;
    }
    for (const child of root.children) {
      if (isCycleChild(child)) continue;
      if (!childMatchesEligibility(child, eligible, viewerId)) continue;
      place(toDependencyItem(child), child.blockers);
    }
  }

  return { workable, blockedOutOfScope };
}

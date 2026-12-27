import type { EligibleFilter } from "../config/schema.js";
import type { Comment, SubIssueSpec, TriageSource, WorkItem } from "../loop/ports.js";
import { GHOSTRAIL_MARKER } from "../publish/githost.js";
import {
  type DependencyItem,
  parseDependencyRoots,
  resolveEpicDependencies,
} from "./dependencies.js";

/**
 * Issues a Linear GraphQL operation and resolves the `data` payload. Injectable
 * so the network layer can be faked in tests. Implementations should throw on a
 * transport error or a GraphQL `errors` array.
 */
export type LinearRequester = (
  query: string,
  variables: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

/** Default HTTP timeout for Linear GraphQL requests (30s). */
export const DEFAULT_LINEAR_TIMEOUT_MS = 30_000;

/** Maximum page size requested from Linear's `issues` connection. */
const MAX_ELIGIBLE_PAGE_SIZE = 100;

/** Minimum page size requested from Linear's `issues` connection. */
const MIN_ELIGIBLE_PAGE_SIZE = 50;

/** How much of a failed response body to keep in the thrown error message. */
const ERROR_BODY_LIMIT = 500;

/**
 * The human-readable half of a GraphQL `errors` array: the `message` of each
 * entry, joined.
 *
 * Linear wraps the sentence an operator needs in `locations` and `extensions`
 * and escapes its inner quotes, so the raw body reads as noise and the part
 * that names the broken field is what the truncation drops. Returns undefined
 * when `raw` is not a GraphQL error array, so a caller can fall back to the
 * body as sent.
 */
function graphqlErrorMessages(raw: unknown): string | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const messages: string[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const message = (entry as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) messages.push(message);
  }
  return messages.length > 0 ? messages.join("; ") : undefined;
}

/** The most legible account of a failed response body that the body supports. */
function describeErrorBody(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return trimmed.slice(0, ERROR_BODY_LIMIT);
  }
  const messages =
    parsed !== null && typeof parsed === "object"
      ? graphqlErrorMessages((parsed as { errors?: unknown }).errors)
      : undefined;
  return (messages ?? trimmed).slice(0, ERROR_BODY_LIMIT);
}

/**
 * A default requester over `fetch`, authenticating with a Linear personal API
 * key (sent verbatim in the Authorization header, per Linear's API).
 */
export function createFetchRequester(
  apiKey: string,
  endpoint: string = LINEAR_ENDPOINT,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_LINEAR_TIMEOUT_MS,
): LinearRequester {
  return async (query, variables) => {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: apiKey },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // Linear puts the reason in the body: a validation failure names the
      // exact field and argument at fault. Dropping it leaves an operator with
      // a bare status repeated every tick and nothing to act on (TJ-1661).
      // A body that cannot be read is not itself the error, so the status is
      // still reported either way.
      const detail = await response.text().catch(() => "");
      const described = describeErrorBody(detail);
      throw new Error(
        `Linear HTTP ${response.status}${described.length > 0 ? `: ${described}` : ""}`,
      );
    }
    const body = (await response.json()) as { data?: unknown; errors?: unknown };
    // An empty `errors` array is not an error. The GraphQL spec says the entry
    // should be absent when nothing was raised, but a server that sends `[]`
    // anyway describes a success, and failing on it would throw an error whose
    // whole content is `[]`.
    const failed = graphqlErrorMessages(body.errors);
    if (failed !== undefined) {
      throw new Error(`Linear GraphQL error: ${failed}`);
    }
    return (body.data ?? {}) as Record<string, unknown>;
  };
}

/** A Linear issue node as returned by the eligible-issues query. */
interface IssueNode {
  id: string;
  identifier: string;
  title: string;
  /** Optional: a node is kept even without a url (which is only for display). */
  url?: string;
  /**
   * Optional: the issue body. The agent cannot open the url (it has no network
   * tools), so this is the only place the issue's actual content reaches it.
   */
  description?: string;
}

/**
 * `inverseRelations` on an issue is the incoming side of its relations: for a
 * `blocks` relation, the issues that block it (see `IssueRelationCreate`
 * below, which always creates the relation from the blocker's side). Fetched
 * on both roots and children so `resolveEpicDependencies` can gate readiness
 * on them (TJ-1638); a query whose fake payload omits these fields (every
 * existing test) parses to no children and no blockers, which is exactly the
 * pre-TJ-1638 behavior.
 *
 * The connection is unfiltered because Linear's `Issue.inverseRelations` takes
 * no `filter` argument, only paging. Asking for one is not a narrower query,
 * it is a query the server rejects at validation: it made every tick fail with
 * `Linear HTTP 400` for two releases (TJ-1660). So each node carries its
 * `type` and `parseBlockerRefs` keeps the `blocks` ones, which is also what
 * stops a `related` or `duplicate` relation from being read as a blocker.
 */
export const ELIGIBLE_ISSUES_QUERY = `
query EligibleIssues($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes {
      id identifier title url description
      project { id }
      labels { nodes { name } }
      inverseRelations(first: 50) {
        nodes {
          type
          issue {
            id identifier
            state { type }
            labels { nodes { name } }
            parent { id identifier labels { nodes { name } } }
          }
        }
      }
      children(first: 100) {
        nodes {
          id identifier title url description
          labels { nodes { name } }
          state { name type }
          assignee { id email }
          inverseRelations(first: 50) {
            nodes {
              type
              issue {
                id identifier
                state { type }
                labels { nodes { name } }
                parent { id identifier labels { nodes { name } } }
              }
            }
          }
        }
      }
    }
  }
}`;

/** Scope in which to build a filter: the team key, optional project, and, when
 * the assignee is `"me"`, the resolved viewer id to match. */
export interface FilterScope {
  teamKey?: string;
  project?: string;
  viewerId?: string;
}

/**
 * Translate an assignee constraint into a Linear `assignee` sub-filter, or
 * undefined when there is nothing to filter. `"unassigned"` matches a null
 * assignee; `"me"` matches `viewerId` (dropped if the viewer is unresolved, so
 * we never accidentally match everyone); anything containing `@` matches by
 * email; otherwise by user id.
 */
export function assigneeClause(
  assignee: string | undefined,
  viewerId?: string,
): Record<string, unknown> | undefined {
  if (assignee === undefined) return undefined;
  if (assignee === "unassigned") return { null: true };
  if (assignee === "me") return viewerId === undefined ? undefined : { id: { eq: viewerId } };
  if (assignee.includes("@")) return { email: { eq: assignee } };
  return { id: { eq: assignee } };
}

/**
 * Build the Linear `IssueFilter` for an eligibility spec. Every provided
 * constraint is combined (implicit AND): team key, project name, state name,
 * assignee, required labels, and excluded labels (via `and`). Only the
 * provided fields are included.
 */
export function buildIssueFilter(
  eligible: EligibleFilter,
  scope: FilterScope = {},
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (scope.teamKey !== undefined) filter.team = { key: { eq: scope.teamKey } };
  if (scope.project !== undefined) filter.project = { name: { eq: scope.project } };
  if (eligible.state !== undefined) filter.state = { name: { eq: eligible.state } };
  const assignee = assigneeClause(eligible.assignee, scope.viewerId);
  if (assignee !== undefined) filter.assignee = assignee;
  const andClauses: Record<string, unknown>[] = [];
  for (const name of eligible.labels) {
    andClauses.push({ labels: { some: { name: { eq: name } } } });
  }
  for (const name of eligible.excludeLabels ?? []) {
    andClauses.push({ labels: { every: { name: { neqIgnoreCase: name } } } });
  }
  if (andClauses.length > 0) {
    filter.and = andClauses;
  }
  return filter;
}

/** Extract issue nodes from an `issues` query payload, ignoring malformed nodes. */
export function parseIssueNodes(data: Record<string, unknown>): IssueNode[] {
  // The declared type says this is an object, but the requester is injectable
  // and the payload is external data, so the guard is cheap next to a parser
  // that throws on the one input a caller cannot see coming.
  if (data === null || typeof data !== "object") return [];
  const issues = data.issues as { nodes?: unknown } | undefined;
  const nodes = Array.isArray(issues?.nodes) ? issues.nodes : [];
  const parsed: IssueNode[] = [];
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    const { id, identifier, title, url, description } = record;
    // Require the identifying fields; `url` and `description` are extras, so a
    // node without them is still kept (mapped undefined) rather than silently
    // dropped. An empty description is treated as absent: it says nothing, and
    // rendering an empty section into the prompt is worse than omitting it.
    if (typeof id === "string" && typeof identifier === "string" && typeof title === "string") {
      parsed.push({
        id,
        identifier,
        title,
        ...(typeof url === "string" ? { url } : {}),
        ...(typeof description === "string" && description.trim().length > 0
          ? { description: description.trim() }
          : {}),
      });
    }
  }
  return parsed;
}

export const BOOTSTRAP_QUERY = `
query Bootstrap($teamKey: String!) {
  viewer { id email }
  teams(filter: { key: { eq: $teamKey } }) { nodes { id } }
  workflowStates(filter: { team: { key: { eq: $teamKey } } }) {
    nodes { id name }
  }
}`;

const ISSUE_CREATE = `
mutation IssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier title url } }
}`;

const ISSUE_CHILDREN_QUERY = `
query IssueChildren($id: String!, $after: String) {
  issue(id: $id) {
    children(first: 100, after: $after) {
      nodes { id identifier title url description }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const MAX_CHILD_ISSUE_PAGES = 20;

/** Extract child issues from an `issue.children` payload, skipping malformed nodes. */
export function parseChildIssues(data: Record<string, unknown>): IssueNode[] {
  if (data === null || typeof data !== "object") return [];
  const issue = data.issue as { children?: { nodes?: unknown } } | undefined;
  const nodes = Array.isArray(issue?.children?.nodes) ? issue.children.nodes : [];
  return parseIssueNodes({ issues: { nodes } });
}

function nextChildrenCursor(data: Record<string, unknown>): string | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const issue = data.issue as
    | { children?: { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } } }
    | undefined;
  const pageInfo = issue?.children?.pageInfo;
  if (pageInfo?.hasNextPage !== true) return undefined;
  return typeof pageInfo.endCursor === "string" && pageInfo.endCursor.length > 0
    ? pageInfo.endCursor
    : undefined;
}

const ISSUE_RELATION_CREATE = `
mutation IssueRelationCreate($input: IssueRelationCreateInput!) {
  issueRelationCreate(input: $input) { success }
}`;

const ISSUE_UPDATE = `
mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`;

const COMMENT_CREATE = `
mutation CommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success }
}`;

const COMMENT_RESOLVE = `
mutation CommentResolve($id: String!) {
  commentResolve(id: $id) { success }
}`;

const ISSUE_COMMENTS_QUERY = `
query IssueComments($id: String!) {
  issue(id: $id) {
    id
    comments(first: 100) {
      nodes { id body createdAt resolvedAt parent { id } user { id email displayName } }
    }
  }
}`;

const ISSUE_ID_QUERY = `
query IssueId($id: String!) {
  issue(id: $id) {
    id
  }
}`;

/** Extract comments from an `issue.comments` payload, oldest-first as returned. */
export function parseComments(data: Record<string, unknown>): Comment[] {
  const issue = data.issue as { comments?: { nodes?: unknown } } | undefined;
  const nodes = Array.isArray(issue?.comments?.nodes) ? issue.comments.nodes : [];
  const out: Comment[] = [];
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    const { body, createdAt } = record;
    if (typeof body !== "string" || typeof createdAt !== "string") continue;
    const user = record.user as
      | { id?: unknown; email?: unknown; displayName?: unknown }
      | null
      | undefined;
    const author =
      typeof user?.displayName === "string" && user.displayName.trim().length > 0
        ? user.displayName
        : "unknown";
    const authorId =
      typeof user?.email === "string" && user.email.trim().length > 0
        ? user.email.trim()
        : typeof user?.id === "string" && user.id.trim().length > 0
          ? user.id.trim()
          : undefined;
    const id = typeof record.id === "string" && record.id.length > 0 ? record.id : undefined;
    const parent = record.parent as { id?: unknown } | null | undefined;
    const parentId = typeof parent?.id === "string" && parent.id.length > 0 ? parent.id : undefined;
    const resolved =
      typeof record.resolvedAt === "string" && record.resolvedAt.length > 0 ? true : undefined;
    out.push({
      ...(id === undefined ? {} : { id }),
      ...(parentId === undefined ? {} : { parentId }),
      ...(resolved === undefined ? {} : { resolved }),
      author,
      ...(authorId === undefined ? {} : { authorId }),
      body,
      createdAt,
    });
  }
  return out;
}

const ISSUE_HISTORY_QUERY = `
query IssueHistory($id: String!) {
  issue(id: $id) {
    history(first: 50) {
      nodes { createdAt fromAssignee { id } toAssignee { id } }
    }
  }
}`;

const ISSUE_CLAIM_STATE_QUERY = `
query IssueClaimState($id: String!) {
  issue(id: $id) {
    id
    state { id name }
    assignee { id email }
  }
}`;

/**
 * Every GraphQL document this module sends, by operation name.
 *
 * Exported so one test can check all of them against Linear's schema instead
 * of each one being trusted because it looks right. A document that only ever
 * meets a fake requester is never told it is invalid: `ELIGIBLE_ISSUES_QUERY`
 * asked `inverseRelations` for an argument it does not have, every test passed,
 * and every real tick failed for two releases (TJ-1660).
 *
 * Add a document here when you add one, or it ships unchecked.
 */
export const LINEAR_DOCUMENTS: Readonly<Record<string, string>> = {
  EligibleIssues: ELIGIBLE_ISSUES_QUERY,
  Bootstrap: BOOTSTRAP_QUERY,
  IssueCreate: ISSUE_CREATE,
  IssueChildren: ISSUE_CHILDREN_QUERY,
  IssueRelationCreate: ISSUE_RELATION_CREATE,
  IssueUpdate: ISSUE_UPDATE,
  CommentCreate: COMMENT_CREATE,
  CommentResolve: COMMENT_RESOLVE,
  IssueComments: ISSUE_COMMENTS_QUERY,
  IssueId: ISSUE_ID_QUERY,
  IssueHistory: ISSUE_HISTORY_QUERY,
  IssueClaimState: ISSUE_CLAIM_STATE_QUERY,
};

/** One assignment-relevant issue-history entry. */
export interface HistoryEntry {
  createdAt: string;
  fromAssigneeId: string | null;
  toAssigneeId: string | null;
}

/** Extract assignment history entries from an `issue.history` payload. */
export function parseHistory(data: Record<string, unknown>): HistoryEntry[] {
  const issue = data.issue as { history?: { nodes?: unknown } } | undefined;
  const nodes = Array.isArray(issue?.history?.nodes) ? issue.history.nodes : [];
  const out: HistoryEntry[] = [];
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    const createdAt = record.createdAt;
    if (typeof createdAt !== "string") continue;
    const from = (record.fromAssignee as { id?: unknown } | null | undefined)?.id;
    const to = (record.toAssignee as { id?: unknown } | null | undefined)?.id;
    out.push({
      createdAt,
      fromAssigneeId: typeof from === "string" ? from : null,
      toAssigneeId: typeof to === "string" ? to : null,
    });
  }
  return out;
}

/**
 * The assignee an issue had immediately before the bot (`botId`) was assigned to
 * it: the `fromAssignee` of the most recent history entry whose `toAssignee` is
 * the bot. Returns null when there was no prior assignee (or no such event), so
 * the caller unassigns.
 */
export function lastAssigneeBeforeBot(history: HistoryEntry[], botId: string): string | null {
  const [mostRecent] = history
    .filter((entry) => entry.toAssigneeId === botId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return mostRecent === undefined ? null : mostRecent.fromAssigneeId;
}

/** Resolved, cached identifiers for the acting user, the team, and its states. */
interface Bootstrap {
  viewerId: string;
  viewerEmail?: string;
  teamId: string;
  stateIdByName: Map<string, string>;
}

export interface LinearSourceOptions {
  /** The team key, e.g. "TJ". */
  team: string;
  /** Optional Linear project name to scope eligibility to. */
  project?: string;
  eligible: EligibleFilter;
  /** State to claim into; defaults to "In Progress". */
  inProgressState?: string;
  /** State to reset to; defaults to the eligible state, else "Todo". */
  resetState?: string;
  maxItems?: number;
}

interface ResolvedOptions {
  team: string;
  project?: string;
  eligible: EligibleFilter;
  inProgressState: string;
  explicitInProgressState: boolean;
  resetState: string;
  explicitResetState: boolean;
  maxItems: number;
}

/**
 * The Linear implementation of the {@link Source} port, over the GraphQL API
 * (a headless `claude -p` has no Linear MCP). Claiming an item pre-checks
 * current state and assignee, moves it to the in-progress state and assigns it
 * to the acting user, and re-reads the issue to verify ownership (Linear's
 * GraphQL API has no atomic compare-and-set). Reset returns it to the reset
 * state, unassigning in "unassigned" and any-assignee modes while preserving
 * the bot assignee in "me" mode so the item remains in the bot's eligible pool.
 */
export class LinearSource implements TriageSource {
  private readonly request: LinearRequester;
  private readonly opts: ResolvedOptions;
  private bootstrap?: Bootstrap;
  private readonly uuidByIdentifier = new Map<string, string>();
  private readonly projectIdByIdentifier = new Map<string, string>();

  constructor(request: LinearRequester, opts: LinearSourceOptions) {
    this.request = request;
    this.opts = {
      team: opts.team,
      ...(opts.project === undefined ? {} : { project: opts.project }),
      eligible: opts.eligible,
      inProgressState: opts.inProgressState ?? "In Progress",
      explicitInProgressState: opts.inProgressState !== undefined,
      resetState: opts.resetState ?? opts.eligible.state ?? "Todo",
      explicitResetState: opts.resetState !== undefined,
      maxItems: opts.maxItems ?? 50,
    };
  }

  async listEligible(): Promise<WorkItem[]> {
    if (this.opts.maxItems <= 0) return [];
    // Only "me" needs the viewer id, and only then do we pay for a bootstrap.
    const viewerId =
      this.opts.eligible.assignee === "me" ? (await this.ensureBootstrap()).viewerId : undefined;
    const filter = buildIssueFilter(this.opts.eligible, {
      teamKey: this.opts.team,
      ...(this.opts.project === undefined ? {} : { project: this.opts.project }),
      ...(viewerId === undefined ? {} : { viewerId }),
    });
    // Decouple GraphQL page size from maxItemsPerRun so client-side filtering
    // (recurrence, retry backoff, epic dependencies) does not starve later items,
    // while still honoring an explicit maxItems > MAX_ELIGIBLE_PAGE_SIZE.
    const pageSize = Math.max(
      this.opts.maxItems,
      Math.min(Math.max(this.opts.maxItems * 5, MIN_ELIGIBLE_PAGE_SIZE), MAX_ELIGIBLE_PAGE_SIZE),
    );
    const data = await this.request(ELIGIBLE_ISSUES_QUERY, {
      filter,
      first: pageSize,
    });

    // Epics and dependencies (TJ-1638): a root with children is an epic, whose
    // children (not the epic itself) are the workable candidates, gated on the
    // `blocks` relations triage records. See specs/epic-dependencies.spec.md.
    const roots = parseDependencyRoots(data, this.opts.eligible.labels);
    for (const root of roots) {
      this.uuidByIdentifier.set(root.identifier, root.id);
      if (root.projectId !== undefined) {
        this.projectIdByIdentifier.set(root.identifier, root.projectId);
      }
      for (const child of root.children) this.uuidByIdentifier.set(child.identifier, child.id);
    }
    const discovery = resolveEpicDependencies(roots, this.opts.eligible, viewerId);
    for (const blocked of discovery.blockedOutOfScope) {
      await this.flagOutOfScopeDependency(blocked.item, blocked.blockerIdentifier);
    }

    return discovery.workable.map((item) => ({
      id: item.identifier,
      title: item.title,
      ...(item.url === undefined ? {} : { url: item.url }),
      ...(item.description === undefined ? {} : { description: item.description }),
    }));
  }

  /**
   * An item blocked by a dependency outside the factory's scope never becomes
   * eligible on its own: claim it (so it leaves the eligible pool and this
   * doesn't repeat every tick), say why, and hand it to a human, the same way
   * `runTick` routes a `blocked` agent outcome.
   */
  private async flagOutOfScopeDependency(
    item: DependencyItem,
    blockerIdentifier: string,
  ): Promise<void> {
    const workItem: WorkItem = {
      id: item.identifier,
      title: item.title,
      ...(item.url === undefined ? {} : { url: item.url }),
      ...(item.description === undefined ? {} : { description: item.description }),
    };
    if (!(await this.claim(workItem))) return;
    await this.comment(
      workItem,
      `This issue depends on ${blockerIdentifier}, which is outside the factory's scope (not tagged for this factory, and not a sub-issue of a tagged epic). A human needs to resolve the dependency before the factory can pick this up.`,
    );
    await this.reassignToHuman(workItem);
  }

  private async readClaimState(id: string): Promise<{
    exists: boolean;
    stateId: string | undefined;
    assigneeId: string | null;
    assigneeEmail: string | null;
  }> {
    const data = await this.request(ISSUE_CLAIM_STATE_QUERY, { id });
    const issue = data.issue as
      | {
          state?: { id?: unknown; name?: unknown } | null;
          assignee?: { id?: unknown; email?: unknown } | null;
        }
      | null
      | undefined;
    if (issue == null) {
      return { exists: false, stateId: undefined, assigneeId: null, assigneeEmail: null };
    }
    return {
      exists: true,
      stateId: typeof issue.state?.id === "string" ? issue.state.id : undefined,
      assigneeId: typeof issue.assignee?.id === "string" ? issue.assignee.id : null,
      assigneeEmail: typeof issue.assignee?.email === "string" ? issue.assignee.email : null,
    };
  }

  async claim(item: WorkItem): Promise<boolean> {
    const { viewerId, stateIdByName } = await this.ensureBootstrap();
    const id = await this.uuidFor(item);
    const stateId = stateIdByName.get(this.opts.inProgressState);

    // Linear's GraphQL API has no atomic compare-and-set mutation, so claim()
    // pre-checks the issue state and assignee before writing and re-reads after
    // IssueUpdate to verify ownership and narrow the concurrent-claim window.
    const before = await this.readClaimState(id);
    if (!before.exists) {
      return false;
    }
    if (stateId !== undefined && before.stateId === stateId) {
      return false;
    }
    const configuredAssignee = this.opts.eligible.assignee;
    if (configuredAssignee === "unassigned") {
      if (before.assigneeId !== null) return false;
    } else if (configuredAssignee === "me") {
      if (before.assigneeId !== viewerId) return false;
    } else if (configuredAssignee !== undefined) {
      if (configuredAssignee.includes("@")) {
        if (before.assigneeEmail?.toLowerCase() !== configuredAssignee.toLowerCase()) {
          return false;
        }
      } else if (before.assigneeId !== configuredAssignee) {
        return false;
      }
    }

    await this.request(ISSUE_UPDATE, {
      id,
      input: stateId === undefined ? { assigneeId: viewerId } : { stateId, assigneeId: viewerId },
    });

    const after = await this.readClaimState(id);
    if (!after.exists || after.assigneeId !== viewerId) {
      return false;
    }
    if (stateId !== undefined && after.stateId !== stateId) {
      return false;
    }
    return true;
  }

  async comment(item: WorkItem, body: string): Promise<void> {
    // Carry the marker so the respond pass never treats the bot's own comments
    // as human feedback to act on.
    await this.request(COMMENT_CREATE, {
      input: { issueId: await this.uuidFor(item), body: `${body}\n\n${GHOSTRAIL_MARKER}` },
    });
  }

  async listComments(item: WorkItem): Promise<Comment[]> {
    // Linear's `issue(id:)` resolves the human identifier (e.g. "TJ-123"), so
    // this works in the respond pass without a prior listEligible.
    const data = await this.request(ISSUE_COMMENTS_QUERY, { id: item.id });
    const issueId = (data.issue as { id?: unknown } | undefined)?.id;
    if (typeof issueId === "string" && issueId.length > 0) {
      this.uuidByIdentifier.set(item.id, issueId);
    }
    return parseComments(data);
  }

  async resolveComment(commentId: string): Promise<void> {
    await this.request(COMMENT_RESOLVE, { id: commentId });
  }

  async reassignToHuman(item: WorkItem): Promise<void> {
    const { viewerId } = await this.ensureBootstrap();
    const id = await this.uuidFor(item);
    // Hand the issue back to whoever held it just before the bot; unassign if
    // there was no prior assignee.
    const data = await this.request(ISSUE_HISTORY_QUERY, { id });
    const target = lastAssigneeBeforeBot(parseHistory(data), viewerId);
    await this.request(ISSUE_UPDATE, { id, input: { assigneeId: target } });
  }

  async reset(item: WorkItem): Promise<void> {
    const { stateIdByName } = await this.ensureBootstrap();
    const stateId = stateIdByName.get(this.opts.resetState);
    if (this.opts.eligible.assignee === "me") {
      if (stateId !== undefined) {
        await this.request(ISSUE_UPDATE, {
          id: await this.uuidFor(item),
          input: { stateId },
        });
      }
      return;
    }
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(item),
      input: stateId === undefined ? { assigneeId: null } : { stateId, assigneeId: null },
    });
  }

  async listSubIssues(parent: WorkItem): Promise<WorkItem[]> {
    // Resolves the human identifier directly, so triage and recurring cycles can
    // check for existing children on a retry without a prior listEligible.
    const items: WorkItem[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_CHILD_ISSUE_PAGES; page += 1) {
      const data = await this.request(ISSUE_CHILDREN_QUERY, {
        id: parent.id,
        ...(after === undefined ? {} : { after }),
      });
      const nodes = parseChildIssues(data);
      for (const node of nodes) {
        this.uuidByIdentifier.set(node.identifier, node.id);
        if (seen.has(node.identifier)) continue;
        seen.add(node.identifier);
        items.push({
          id: node.identifier,
          title: node.title,
          ...(node.url === undefined ? {} : { url: node.url }),
          ...(node.description === undefined ? {} : { description: node.description }),
        });
      }
      const next = nextChildrenCursor(data);
      if (next === undefined || next === after) break;
      after = next;
    }
    return items;
  }

  async createSubIssue(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem> {
    const { teamId } = await this.ensureBootstrap();
    const parentId = await this.uuidFor(parent);
    const projectId = this.projectIdByIdentifier.get(parent.id);
    const input = {
      teamId,
      title: spec.title,
      parentId,
      ...(projectId === undefined ? {} : { projectId }),
      ...(spec.description === undefined ? {} : { description: spec.description }),
    };
    const data = await this.request(ISSUE_CREATE, { input });
    const issue = (data.issueCreate as { issue?: unknown } | undefined)?.issue;
    const record = (issue ?? {}) as Record<string, unknown>;
    const { id, identifier, title, url } = record;
    if (typeof id !== "string" || typeof identifier !== "string") {
      throw new Error("Linear: sub-issue create returned no identifier");
    }
    // Cache the new identifier so it can be linked/acted on without a re-list.
    this.uuidByIdentifier.set(identifier, id);
    return {
      id: identifier,
      title: typeof title === "string" ? title : spec.title,
      ...(typeof url === "string" ? { url } : {}),
    };
  }

  async linkBlockedBy(blocked: WorkItem, blocker: WorkItem): Promise<void> {
    const blockedId = await this.uuidFor(blocked);
    const blockerId = await this.uuidFor(blocker);
    // "blocker blocks blocked" is the inverse of "blocked is blocked by blocker".
    await this.request(ISSUE_RELATION_CREATE, {
      input: { issueId: blockerId, relatedIssueId: blockedId, type: "blocks" },
    });
  }

  async markDecomposed(parent: WorkItem): Promise<void> {
    // Unassign only (no state change), so the parent leaves the bot's triage
    // queue but keeps its place otherwise.
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(parent),
      input: { assigneeId: null },
    });
  }

  async getTrustedAuthors(): Promise<readonly string[]> {
    const { viewerId, viewerEmail } = await this.ensureBootstrap();
    const authors: string[] = [];
    if (viewerEmail !== undefined) authors.push(viewerEmail);
    const trimmedId = viewerId.trim();
    if (trimmedId.length > 0 && !authors.includes(trimmedId)) {
      authors.push(trimmedId);
    }
    return authors;
  }

  private async ensureBootstrap(): Promise<Bootstrap> {
    if (this.bootstrap !== undefined) return this.bootstrap;
    const data = await this.request(BOOTSTRAP_QUERY, { teamKey: this.opts.team });
    const viewer = data.viewer as { id?: unknown; email?: unknown } | undefined;
    const states = (data.workflowStates as { nodes?: unknown } | undefined)?.nodes;
    const stateIdByName = new Map<string, string>();
    if (Array.isArray(states)) {
      for (const node of states) {
        const record = node as Record<string, unknown>;
        if (typeof record.id === "string" && typeof record.name === "string") {
          stateIdByName.set(record.name, record.id);
        }
      }
    }
    if (typeof viewer?.id !== "string") throw new Error("Linear bootstrap: no viewer id");
    this.validateExplicitStates(stateIdByName);
    const viewerEmail =
      typeof viewer.email === "string" && viewer.email.trim().length > 0
        ? viewer.email.trim()
        : undefined;
    const teamNodes = (data.teams as { nodes?: unknown } | undefined)?.nodes;
    const firstTeam = Array.isArray(teamNodes) ? (teamNodes[0] as { id?: unknown }) : undefined;
    const teamId = typeof firstTeam?.id === "string" ? firstTeam.id : "";
    this.bootstrap = {
      viewerId: viewer.id,
      ...(viewerEmail === undefined ? {} : { viewerEmail }),
      teamId,
      stateIdByName,
    };
    return this.bootstrap;
  }

  private validateExplicitStates(stateIdByName: ReadonlyMap<string, string>): void {
    const checks: ReadonlyArray<readonly [string, string, boolean]> = [
      ["source.in_progress_state", this.opts.inProgressState, this.opts.explicitInProgressState],
      ["source.reset_state", this.opts.resetState, this.opts.explicitResetState],
    ];
    for (const [field, stateName, explicit] of checks) {
      if (!explicit || stateIdByName.has(stateName)) continue;
      const available = stateIdByName.size > 0 ? [...stateIdByName.keys()].join(", ") : "(none)";
      throw new Error(
        `Linear bootstrap: configured ${field} "${stateName}" does not exist in team "${this.opts.team}" workflow states. Available states: ${available}`,
      );
    }
  }

  private async uuidFor(item: WorkItem): Promise<string> {
    const cached = this.uuidByIdentifier.get(item.id);
    if (cached !== undefined) return cached;
    const data = await this.request(ISSUE_ID_QUERY, { id: item.id });
    const id = (data.issue as { id?: unknown } | undefined)?.id;
    if (typeof id === "string" && id.length > 0) {
      this.uuidByIdentifier.set(item.id, id);
      return id;
    }
    throw new Error(`Linear: unknown issue ${item.id}`);
  }
}

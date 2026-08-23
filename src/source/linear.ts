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

/**
 * A default requester over `fetch`, authenticating with a Linear personal API
 * key (sent verbatim in the Authorization header, per Linear's API).
 */
export function createFetchRequester(
  apiKey: string,
  endpoint: string = LINEAR_ENDPOINT,
  fetchImpl: typeof fetch = fetch,
): LinearRequester {
  return async (query, variables) => {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: apiKey },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw new Error(`Linear HTTP ${response.status}`);
    }
    const body = (await response.json()) as { data?: unknown; errors?: unknown };
    if (body.errors !== undefined) {
      throw new Error(`Linear GraphQL error: ${JSON.stringify(body.errors)}`);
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
 * `inverseRelations(type: blocks)` on an issue is the incoming side of a
 * `blocks` relation: the issues that block it (see `IssueRelationCreate`
 * below, which always creates the relation from the blocker's side). Fetched
 * on both roots and children so `resolveEpicDependencies` can gate readiness
 * on them (TJ-1638); a query whose fake payload omits these fields (every
 * existing test) parses to no children and no blockers, which is exactly the
 * pre-TJ-1638 behavior.
 */
export const ELIGIBLE_ISSUES_QUERY = `
query EligibleIssues($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes {
      id identifier title url description
      inverseRelations(filter: { type: { eq: blocks } }) {
        nodes {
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
          state { name type }
          assignee { id email }
          inverseRelations(filter: { type: { eq: blocks } }) {
            nodes {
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
 * assignee, and each label (via `and`). Only the provided fields are included.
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
  if (eligible.labels.length > 0) {
    filter.and = eligible.labels.map((name) => ({ labels: { some: { name: { eq: name } } } }));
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

const BOOTSTRAP_QUERY = `
query Bootstrap($teamKey: String!) {
  viewer { id }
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
query IssueChildren($id: String!) {
  issue(id: $id) {
    children(first: 100) {
      nodes { id identifier title url description }
    }
  }
}`;

/** Extract child issues from an `issue.children` payload, skipping malformed nodes. */
export function parseChildIssues(data: Record<string, unknown>): IssueNode[] {
  if (data === null || typeof data !== "object") return [];
  const issue = data.issue as { children?: { nodes?: unknown } } | undefined;
  const nodes = Array.isArray(issue?.children?.nodes) ? issue.children.nodes : [];
  return parseIssueNodes({ issues: { nodes } });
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

const ISSUE_COMMENTS_QUERY = `
query IssueComments($id: String!) {
  issue(id: $id) {
    comments(first: 100) {
      nodes { body createdAt user { displayName } }
    }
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
    const author = (record.user as { displayName?: unknown } | null | undefined)?.displayName;
    out.push({ author: typeof author === "string" ? author : "unknown", body, createdAt });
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
  resetState: string;
  maxItems: number;
}

/**
 * The Linear implementation of the {@link Source} port, over the GraphQL API
 * (a headless `claude -p` has no Linear MCP). Claiming an item moves it to the
 * in-progress state and assigns it to the acting user, which removes it from the
 * eligible pool; reset returns it to the reset state, unassigned.
 */
export class LinearSource implements TriageSource {
  private readonly request: LinearRequester;
  private readonly opts: ResolvedOptions;
  private bootstrap?: Bootstrap;
  private readonly uuidByIdentifier = new Map<string, string>();

  constructor(request: LinearRequester, opts: LinearSourceOptions) {
    this.request = request;
    this.opts = {
      team: opts.team,
      ...(opts.project === undefined ? {} : { project: opts.project }),
      eligible: opts.eligible,
      inProgressState: opts.inProgressState ?? "In Progress",
      resetState: opts.resetState ?? opts.eligible.state ?? "Todo",
      maxItems: opts.maxItems ?? 50,
    };
  }

  async listEligible(): Promise<WorkItem[]> {
    // Only "me" needs the viewer id, and only then do we pay for a bootstrap.
    const viewerId =
      this.opts.eligible.assignee === "me" ? (await this.ensureBootstrap()).viewerId : undefined;
    const data = await this.request(ELIGIBLE_ISSUES_QUERY, {
      filter: buildIssueFilter(this.opts.eligible, {
        teamKey: this.opts.team,
        ...(this.opts.project === undefined ? {} : { project: this.opts.project }),
        ...(viewerId === undefined ? {} : { viewerId }),
      }),
      first: this.opts.maxItems,
    });

    // Epics and dependencies (TJ-1638): a root with children is an epic, whose
    // children (not the epic itself) are the workable candidates, gated on the
    // `blocks` relations triage records. See specs/epic-dependencies.spec.md.
    const roots = parseDependencyRoots(data, this.opts.eligible.labels);
    for (const root of roots) {
      this.uuidByIdentifier.set(root.identifier, root.id);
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
    await this.claim(workItem);
    await this.comment(
      workItem,
      `This issue depends on ${blockerIdentifier}, which is outside the factory's scope (not tagged for this factory, and not a sub-issue of a tagged epic). A human needs to resolve the dependency before the factory can pick this up.`,
    );
    await this.reassignToHuman(workItem);
  }

  async claim(item: WorkItem): Promise<boolean> {
    const { viewerId, stateIdByName } = await this.ensureBootstrap();
    const stateId = stateIdByName.get(this.opts.inProgressState);
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(item),
      input: stateId === undefined ? { assigneeId: viewerId } : { stateId, assigneeId: viewerId },
    });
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
    return parseComments(data);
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
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(item),
      input: stateId === undefined ? { assigneeId: null } : { stateId, assigneeId: null },
    });
  }

  async listSubIssues(parent: WorkItem): Promise<WorkItem[]> {
    // Resolves the human identifier directly, so triage can check for existing
    // children on a retry without a prior listEligible.
    const data = await this.request(ISSUE_CHILDREN_QUERY, { id: parent.id });
    const nodes = parseChildIssues(data);
    for (const node of nodes) this.uuidByIdentifier.set(node.identifier, node.id);
    return nodes.map((node) => ({
      id: node.identifier,
      title: node.title,
      ...(node.url === undefined ? {} : { url: node.url }),
      ...(node.description === undefined ? {} : { description: node.description }),
    }));
  }

  async createSubIssue(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem> {
    const { teamId } = await this.ensureBootstrap();
    const parentId = await this.uuidFor(parent);
    const input = {
      teamId,
      title: spec.title,
      parentId,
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

  private async ensureBootstrap(): Promise<Bootstrap> {
    if (this.bootstrap !== undefined) return this.bootstrap;
    const data = await this.request(BOOTSTRAP_QUERY, { teamKey: this.opts.team });
    const viewer = data.viewer as { id?: unknown } | undefined;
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
    const teamNodes = (data.teams as { nodes?: unknown } | undefined)?.nodes;
    const firstTeam = Array.isArray(teamNodes) ? (teamNodes[0] as { id?: unknown }) : undefined;
    const teamId = typeof firstTeam?.id === "string" ? firstTeam.id : "";
    this.bootstrap = { viewerId: viewer.id, teamId, stateIdByName };
    return this.bootstrap;
  }

  private async uuidFor(item: WorkItem): Promise<string> {
    const cached = this.uuidByIdentifier.get(item.id);
    if (cached !== undefined) return cached;
    throw new Error(`Linear: unknown issue ${item.id} (list eligible before acting on it)`);
  }
}

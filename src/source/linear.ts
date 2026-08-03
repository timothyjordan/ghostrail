import type { EligibleFilter } from "../config/schema.js";
import type { Source, WorkItem } from "../loop/ports.js";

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
  url: string;
}

export const ELIGIBLE_ISSUES_QUERY = `
query EligibleIssues($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { id identifier title url }
  }
}`;

/**
 * Build the Linear `IssueFilter` for an eligibility spec: state name, each label
 * (via `and`), unassigned, and optionally scoped to a team key. Only the
 * provided fields are included.
 */
export function buildIssueFilter(
  eligible: EligibleFilter,
  teamKey?: string,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (teamKey !== undefined) filter.team = { key: { eq: teamKey } };
  if (eligible.state !== undefined) filter.state = { name: { eq: eligible.state } };
  if (eligible.unassigned) filter.assignee = { null: true };
  if (eligible.labels.length > 0) {
    filter.and = eligible.labels.map((name) => ({ labels: { some: { name: { eq: name } } } }));
  }
  return filter;
}

/** Extract issue nodes from an `issues` query payload, ignoring malformed nodes. */
export function parseIssueNodes(data: Record<string, unknown>): IssueNode[] {
  const issues = data.issues as { nodes?: unknown } | undefined;
  const nodes = Array.isArray(issues?.nodes) ? issues.nodes : [];
  const parsed: IssueNode[] = [];
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    const { id, identifier, title, url } = record;
    if (
      typeof id === "string" &&
      typeof identifier === "string" &&
      typeof title === "string" &&
      typeof url === "string"
    ) {
      parsed.push({ id, identifier, title, url });
    }
  }
  return parsed;
}

const BOOTSTRAP_QUERY = `
query Bootstrap($teamKey: String!) {
  viewer { id }
  workflowStates(filter: { team: { key: { eq: $teamKey } } }) {
    nodes { id name }
  }
}`;

const ISSUE_UPDATE = `
mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`;

const COMMENT_CREATE = `
mutation CommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success }
}`;

/** Resolved, cached identifiers for the acting user and the team's states. */
interface Bootstrap {
  viewerId: string;
  stateIdByName: Map<string, string>;
}

export interface LinearSourceOptions {
  teamKey: string;
  eligible: EligibleFilter;
  /** State to claim into; defaults to "In Progress". */
  inProgressState?: string;
  /** State to reset to; defaults to the eligible state, else "Todo". */
  resetState?: string;
  maxItems?: number;
}

/**
 * The Linear implementation of the {@link Source} port, over the GraphQL API
 * (a headless `claude -p` has no Linear MCP). Claiming an item moves it to the
 * in-progress state and assigns it to the acting user, which removes it from the
 * eligible pool; reset returns it to the reset state, unassigned.
 */
export class LinearSource implements Source {
  private readonly request: LinearRequester;
  private readonly opts: Required<Omit<LinearSourceOptions, "eligible">> & {
    eligible: EligibleFilter;
  };
  private bootstrap?: Bootstrap;
  private readonly uuidByIdentifier = new Map<string, string>();

  constructor(request: LinearRequester, opts: LinearSourceOptions) {
    this.request = request;
    this.opts = {
      teamKey: opts.teamKey,
      eligible: opts.eligible,
      inProgressState: opts.inProgressState ?? "In Progress",
      resetState: opts.resetState ?? opts.eligible.state ?? "Todo",
      maxItems: opts.maxItems ?? 50,
    };
  }

  async listEligible(): Promise<WorkItem[]> {
    const data = await this.request(ELIGIBLE_ISSUES_QUERY, {
      filter: buildIssueFilter(this.opts.eligible, this.opts.teamKey),
      first: this.opts.maxItems,
    });
    const nodes = parseIssueNodes(data);
    for (const node of nodes) this.uuidByIdentifier.set(node.identifier, node.id);
    return nodes.map((node) => ({ id: node.identifier, title: node.title, url: node.url }));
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
    await this.request(COMMENT_CREATE, { input: { issueId: await this.uuidFor(item), body } });
  }

  async reassignToHuman(item: WorkItem): Promise<void> {
    const { viewerId } = await this.ensureBootstrap();
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(item),
      input: { assigneeId: viewerId },
    });
  }

  async reset(item: WorkItem): Promise<void> {
    const { stateIdByName } = await this.ensureBootstrap();
    const stateId = stateIdByName.get(this.opts.resetState);
    await this.request(ISSUE_UPDATE, {
      id: await this.uuidFor(item),
      input: stateId === undefined ? { assigneeId: null } : { stateId, assigneeId: null },
    });
  }

  private async ensureBootstrap(): Promise<Bootstrap> {
    if (this.bootstrap !== undefined) return this.bootstrap;
    const data = await this.request(BOOTSTRAP_QUERY, { teamKey: this.opts.teamKey });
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
    this.bootstrap = { viewerId: viewer.id, stateIdByName };
    return this.bootstrap;
  }

  private async uuidFor(item: WorkItem): Promise<string> {
    const cached = this.uuidByIdentifier.get(item.id);
    if (cached !== undefined) return cached;
    throw new Error(`Linear: unknown issue ${item.id} (list eligible before acting on it)`);
  }
}

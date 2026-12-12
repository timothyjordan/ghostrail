import type { GhRunner } from "../../src/publish/gh.js";
import { GitHubIssuesSource, formatIssueId } from "../../src/source/github.js";
import { type LinearRequester, LinearSource } from "../../src/source/linear.js";
import {
  type SourceAdapterRegistration,
  type SourceHarnessInstance,
  type SourceScenario,
  sourceConformance,
} from "./conformance.js";

const LINEAR_BOT_ID = "linear-bot-id";
const LINEAR_BOT_EMAIL = "bot@ghostrail.test";
const LINEAR_BOT_NAME = "Ghostrail Bot";

const LINEAR_STATES = [
  { id: "s-todo", name: "Todo" },
  { id: "s-inprog", name: "In Progress" },
  { id: "s-done", name: "Done" },
] as const;

interface LinearCommentRecord {
  body: string;
  createdAt: string;
  user: { id?: string; email?: string; displayName?: string } | null;
}

interface LinearHistoryRecord {
  createdAt: string;
  fromAssignee: { id: string } | null;
  toAssignee: { id: string } | null;
}

interface LinearIssueRecord {
  key: string;
  uuid: string;
  identifier: string;
  title: string;
  url?: string;
  description?: string;
  stateId: string;
  stateName: string;
  labels: string[];
  assigneeId: string | null;
  comments: LinearCommentRecord[];
  history: LinearHistoryRecord[];
}

function linearStateForStatus(status: "eligible" | "in-progress" | "closed"): {
  id: string;
  name: string;
} {
  if (status === "in-progress") return { id: "s-inprog", name: "In Progress" };
  if (status === "closed") return { id: "s-done", name: "Done" };
  return { id: "s-todo", name: "Todo" };
}

function toLinearAssigneeId(assignee: string | undefined): string | null {
  if (assignee === undefined) return null;
  if (assignee === "bot") return LINEAR_BOT_ID;
  return `human:${assignee}`;
}

function fromLinearAssigneeId(assigneeId: string | null): string[] {
  if (assigneeId === null) return [];
  if (assigneeId === LINEAR_BOT_ID) return ["bot"];
  return [assigneeId.startsWith("human:") ? assigneeId.slice("human:".length) : assigneeId];
}

function matchesLinearFilter(issue: LinearIssueRecord, filter: Record<string, unknown>): boolean {
  const stateFilter = filter.state as { name?: { eq?: unknown } } | undefined;
  if (typeof stateFilter?.name?.eq === "string" && issue.stateName !== stateFilter.name.eq) {
    return false;
  }

  const assigneeFilter = filter.assignee as
    | { null?: unknown; id?: { eq?: unknown }; email?: { eq?: unknown } }
    | undefined;
  if (assigneeFilter !== undefined) {
    if (assigneeFilter.null === true && issue.assigneeId !== null) return false;
    if (typeof assigneeFilter.id?.eq === "string" && issue.assigneeId !== assigneeFilter.id.eq) {
      return false;
    }
    if (typeof assigneeFilter.email?.eq === "string") {
      const expected =
        assigneeFilter.email.eq === LINEAR_BOT_EMAIL ? LINEAR_BOT_ID : assigneeFilter.email.eq;
      if (issue.assigneeId !== expected) return false;
    }
  }

  const andClauses = filter.and;
  if (Array.isArray(andClauses)) {
    for (const clause of andClauses) {
      const labelName = (clause as { labels?: { some?: { name?: { eq?: unknown } } } } | undefined)
        ?.labels?.some?.name?.eq;
      if (typeof labelName === "string" && !issue.labels.includes(labelName)) {
        return false;
      }
    }
  }

  return true;
}

function createLinearHarness(scenario: SourceScenario): SourceHarnessInstance {
  let tick = 0;
  const nextIso = (): string => {
    tick += 1;
    return new Date(Date.UTC(2026, 5, 1, 0, 0, tick)).toISOString();
  };

  const issues: LinearIssueRecord[] = scenario.issues.map((seed, index) => {
    const state = linearStateForStatus(seed.status);
    return {
      key: seed.key,
      uuid: `uuid-${index + 1}`,
      identifier: `TJ-${index + 1}`,
      title: seed.title,
      ...(seed.url === undefined ? {} : { url: seed.url }),
      ...(seed.description === undefined ? {} : { description: seed.description }),
      stateId: state.id,
      stateName: state.name,
      labels: [...(seed.labels ?? [])],
      assigneeId: toLinearAssigneeId(seed.assignee),
      comments: (seed.comments ?? []).map((comment) => ({
        body: comment.body,
        createdAt: comment.createdAt,
        user:
          comment.author === undefined && comment.authorId === undefined
            ? null
            : {
                ...(comment.authorId === undefined ? {} : { email: comment.authorId }),
                ...(comment.author === undefined ? {} : { displayName: comment.author }),
              },
      })),
      history: [],
    };
  });

  const byKey = new Map(issues.map((issue) => [issue.key, issue]));
  const findById = (id: unknown): LinearIssueRecord | undefined => {
    if (typeof id !== "string") return undefined;
    return issues.find((issue) => issue.uuid === id || issue.identifier === id);
  };

  const requester: LinearRequester = async (query, variables) => {
    if (scenario.failTransport) {
      throw new Error("simulated Linear transport failure");
    }

    if (query.includes("query Bootstrap")) {
      return {
        viewer: { id: LINEAR_BOT_ID, email: LINEAR_BOT_EMAIL },
        teams: { nodes: [{ id: "team-1" }] },
        workflowStates: { nodes: LINEAR_STATES.map((s) => ({ ...s })) },
      };
    }

    if (query.includes("query EligibleIssues")) {
      const filter = (variables.filter ?? {}) as Record<string, unknown>;
      const first = typeof variables.first === "number" ? variables.first : issues.length;
      const nodes = issues
        .filter((issue) => matchesLinearFilter(issue, filter))
        .slice(0, first)
        .map((issue) => ({
          id: issue.uuid,
          identifier: issue.identifier,
          title: issue.title,
          ...(issue.url === undefined ? {} : { url: issue.url }),
          ...(issue.description === undefined ? {} : { description: issue.description }),
        }));
      return { issues: { nodes } };
    }

    if (query.includes("query IssueId")) {
      const issue = findById(variables.id);
      return { issue: issue === undefined ? null : { id: issue.uuid } };
    }

    if (query.includes("query IssueClaimState")) {
      const issue = findById(variables.id);
      if (issue === undefined) return { issue: null };
      return {
        issue: {
          id: issue.uuid,
          state: { id: issue.stateId, name: issue.stateName },
          assignee:
            issue.assigneeId === null
              ? null
              : {
                  id: issue.assigneeId,
                  email: issue.assigneeId === LINEAR_BOT_ID ? LINEAR_BOT_EMAIL : null,
                },
        },
      };
    }

    if (query.includes("mutation IssueUpdate")) {
      const issue = findById(variables.id);
      if (issue === undefined) throw new Error(`unknown Linear issue ${String(variables.id)}`);
      const input = (variables.input ?? {}) as { stateId?: unknown; assigneeId?: unknown };
      if (typeof input.stateId === "string") {
        const matched = LINEAR_STATES.find((s) => s.id === input.stateId);
        if (matched !== undefined) {
          issue.stateId = matched.id;
          issue.stateName = matched.name;
        }
      }
      if ("assigneeId" in input) {
        const nextAssignee = typeof input.assigneeId === "string" ? input.assigneeId : null;
        if (nextAssignee !== issue.assigneeId) {
          issue.history.push({
            createdAt: nextIso(),
            fromAssignee: issue.assigneeId === null ? null : { id: issue.assigneeId },
            toAssignee: nextAssignee === null ? null : { id: nextAssignee },
          });
          issue.assigneeId = nextAssignee;
        }
      }
      return { issueUpdate: { success: true } };
    }

    if (query.includes("query IssueHistory")) {
      const issue = findById(variables.id);
      return { issue: { history: { nodes: issue === undefined ? [] : [...issue.history] } } };
    }

    if (query.includes("mutation CommentCreate")) {
      const input = (variables.input ?? {}) as { issueId?: unknown; body?: unknown };
      const issue = findById(input.issueId);
      if (issue === undefined) throw new Error(`unknown Linear issue ${String(input.issueId)}`);
      issue.comments.push({
        body: String(input.body ?? ""),
        createdAt: nextIso(),
        user: { id: LINEAR_BOT_ID, email: LINEAR_BOT_EMAIL, displayName: LINEAR_BOT_NAME },
      });
      return { commentCreate: { success: true } };
    }

    if (query.includes("query IssueComments")) {
      const issue = findById(variables.id);
      if (issue === undefined) return { issue: null };
      return {
        issue: {
          id: issue.uuid,
          comments: { nodes: [...issue.comments] },
        },
      };
    }

    throw new Error(`unhandled Linear operation in conformance harness: ${query}`);
  };

  const source = new LinearSource(requester, {
    team: "TJ",
    eligible: {
      ...(scenario.eligible.state === undefined ? { state: "Todo" } : {}),
      ...scenario.eligible,
    },
    inProgressState: "In Progress",
    resetState: "Todo",
    ...(scenario.maxItems === undefined ? {} : { maxItems: scenario.maxItems }),
  });

  const requireIssue = (key: string): LinearIssueRecord => {
    const issue = byKey.get(key);
    if (issue === undefined) throw new Error(`unknown seed issue key "${key}"`);
    return issue;
  };

  return {
    source,
    itemFor: (key) => {
      const issue = requireIssue(key);
      return {
        id: issue.identifier,
        title: issue.title,
        ...(issue.url === undefined ? {} : { url: issue.url }),
      };
    },
    assigneesOf: (key) => fromLinearAssigneeId(requireIssue(key).assigneeId),
    rawCommentsOf: (key) => requireIssue(key).comments.map((c) => c.body),
    claimExternally: (key, actor = "external-worker") => {
      const issue = requireIssue(key);
      const nextAssignee = toLinearAssigneeId(actor);
      issue.history.push({
        createdAt: nextIso(),
        fromAssignee: issue.assigneeId === null ? null : { id: issue.assigneeId },
        toAssignee: nextAssignee === null ? null : { id: nextAssignee },
      });
      issue.stateId = "s-inprog";
      issue.stateName = "In Progress";
      issue.assigneeId = nextAssignee;
    },
  };
}

const GITHUB_BOT_LOGIN = "ghostrail-bot";
const GITHUB_IN_PROGRESS_LABEL = "in-progress";
const GITHUB_REPO = "acme/demo";

interface GitHubCommentRecord {
  author: { login: string } | null;
  authorAssociation: string;
  body: string;
  createdAt: string;
}

interface GitHubIssueRecord {
  key: string;
  number: number;
  title: string;
  url?: string;
  description?: string;
  state: "open" | "closed";
  labels: string[];
  assignees: string[];
  comments: GitHubCommentRecord[];
}

function toGitHubLogin(assignee: string): string {
  return assignee === "bot" ? GITHUB_BOT_LOGIN : assignee;
}

function fromGitHubLogins(logins: readonly string[]): string[] {
  return logins.map((login) => (login === GITHUB_BOT_LOGIN ? "bot" : login));
}

function createGitHubIssuesHarness(scenario: SourceScenario): SourceHarnessInstance {
  let tick = 0;
  const nextIso = (): string => {
    tick += 1;
    return new Date(Date.UTC(2026, 5, 1, 0, 0, tick)).toISOString();
  };

  const issues: GitHubIssueRecord[] = scenario.issues.map((seed, index) => {
    const labels = [...(seed.labels ?? [])];
    if (seed.status === "in-progress" && !labels.includes(GITHUB_IN_PROGRESS_LABEL)) {
      labels.push(GITHUB_IN_PROGRESS_LABEL);
    }
    return {
      key: seed.key,
      number: index + 1,
      title: seed.title,
      ...(seed.url === undefined ? {} : { url: seed.url }),
      ...(seed.description === undefined ? {} : { description: seed.description }),
      state: seed.status === "closed" ? "closed" : "open",
      labels,
      assignees: seed.assignee === undefined ? [] : [toGitHubLogin(seed.assignee)],
      comments: (seed.comments ?? []).map((comment) => ({
        author:
          comment.author !== undefined && comment.author.length > 0
            ? { login: comment.author }
            : null,
        authorAssociation: "OWNER",
        body: comment.body,
        createdAt: comment.createdAt,
      })),
    };
  });

  const byKey = new Map(issues.map((issue) => [issue.key, issue]));
  const findByNumber = (numStr: string | undefined): GitHubIssueRecord | undefined => {
    if (numStr === undefined) return undefined;
    const num = Number(numStr);
    return issues.find((issue) => issue.number === num);
  };

  const runner: GhRunner = async (args) => {
    if (scenario.failTransport) {
      return { exitCode: 1, stdout: "", stderr: "simulated gh transport failure" };
    }

    if (args[0] === "api" && args[1] === "user") {
      return { exitCode: 0, stdout: `${GITHUB_BOT_LOGIN}\n`, stderr: "" };
    }

    if (args[0] === "api" && typeof args[1] === "string" && args[1].startsWith("repos/")) {
      const parsedUrl = new URL(args[1], "https://api.github.com");
      const params = parsedUrl.searchParams;
      const state = params.get("state") ?? "open";
      const labelsParam = params.get("labels");
      const requiredLabels =
        labelsParam !== null && labelsParam.length > 0 ? labelsParam.split(",") : [];
      const assigneeParam = params.get("assignee");
      const page = Number(params.get("page") ?? "1");
      const perPage = Number(params.get("per_page") ?? "100");

      const matching = issues.filter((issue) => {
        if (state !== "all" && issue.state !== state) return false;
        for (const label of requiredLabels) {
          if (!issue.labels.includes(label)) return false;
        }
        if (assigneeParam === "none") {
          if (issue.assignees.length > 0) return false;
        } else if (assigneeParam !== null && assigneeParam.length > 0) {
          if (!issue.assignees.includes(assigneeParam)) return false;
        }
        return true;
      });

      const start = (page - 1) * perPage;
      const slice = matching.slice(start, start + perPage);
      const payload = slice.map((issue) => ({
        number: issue.number,
        title: issue.title,
        ...(issue.url === undefined ? {} : { html_url: issue.url }),
        body: issue.description ?? null,
        assignees: issue.assignees.map((login) => ({ login })),
        labels: issue.labels.map((name) => ({ name })),
        author_association: "OWNER",
      }));
      return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
    }

    if (args[0] === "issue" && args[1] === "view") {
      const issue = findByNumber(args[2]);
      if (issue === undefined) {
        return { exitCode: 1, stdout: "", stderr: `issue ${String(args[2])} not found` };
      }
      const jsonIdx = args.indexOf("--json");
      const fields = jsonIdx >= 0 ? args[jsonIdx + 1] : "";
      if (fields === "comments") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ comments: issue.comments }),
          stderr: "",
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          author: null,
          assignees: issue.assignees.map((login) => ({ login })),
          labels: issue.labels.map((name) => ({ name })),
        }),
        stderr: "",
      };
    }

    if (args[0] === "issue" && args[1] === "edit") {
      const issue = findByNumber(args[2]);
      if (issue === undefined) {
        return { exitCode: 1, stdout: "", stderr: `issue ${String(args[2])} not found` };
      }
      for (let i = 3; i < args.length; i += 1) {
        const flag = args[i];
        const value = args[i + 1];
        if (value === undefined) continue;
        if (flag === "--add-assignee") {
          if (!issue.assignees.includes(value)) issue.assignees.push(value);
          i += 1;
        } else if (flag === "--remove-assignee") {
          issue.assignees = issue.assignees.filter((login) => login !== value);
          i += 1;
        } else if (flag === "--add-label") {
          if (!issue.labels.includes(value)) issue.labels.push(value);
          i += 1;
        } else if (flag === "--remove-label") {
          issue.labels = issue.labels.filter((name) => name !== value);
          i += 1;
        } else if (flag === "--repo") {
          i += 1;
        }
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    if (args[0] === "issue" && args[1] === "comment") {
      const issue = findByNumber(args[2]);
      if (issue === undefined) {
        return { exitCode: 1, stdout: "", stderr: `issue ${String(args[2])} not found` };
      }
      const bodyIdx = args.indexOf("--body");
      const body = bodyIdx >= 0 ? (args[bodyIdx + 1] ?? "") : "";
      issue.comments.push({
        author: { login: GITHUB_BOT_LOGIN },
        authorAssociation: "OWNER",
        body,
        createdAt: nextIso(),
      });
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    return { exitCode: 1, stdout: "", stderr: `unhandled gh command: ${args.join(" ")}` };
  };

  const source = new GitHubIssuesSource(runner, {
    repo: GITHUB_REPO,
    eligible: scenario.eligible,
    inProgressLabel: GITHUB_IN_PROGRESS_LABEL,
    ...(scenario.maxItems === undefined ? {} : { maxItems: scenario.maxItems }),
  });

  const requireIssue = (key: string): GitHubIssueRecord => {
    const issue = byKey.get(key);
    if (issue === undefined) throw new Error(`unknown seed issue key "${key}"`);
    return issue;
  };

  return {
    source,
    itemFor: (key) => {
      const issue = requireIssue(key);
      return {
        id: formatIssueId(issue.number),
        title: issue.title,
        ...(issue.url === undefined ? {} : { url: issue.url }),
      };
    },
    assigneesOf: (key) => fromGitHubLogins(requireIssue(key).assignees),
    rawCommentsOf: (key) => requireIssue(key).comments.map((c) => c.body),
    claimExternally: (key, actor = "external-worker") => {
      const issue = requireIssue(key);
      const login = toGitHubLogin(actor);
      if (!issue.assignees.includes(login)) issue.assignees.push(login);
      if (!issue.labels.includes(GITHUB_IN_PROGRESS_LABEL)) {
        issue.labels.push(GITHUB_IN_PROGRESS_LABEL);
      }
    },
  };
}

/**
 * Registered Source adapters verified by the shared conformance suite.
 * Future adapters (such as Beads) plug in by appending a registration here.
 */
const SOURCE_ADAPTERS: readonly SourceAdapterRegistration[] = [
  { name: "linear", create: createLinearHarness },
  { name: "github-issues", create: createGitHubIssuesHarness },
];

for (const adapter of SOURCE_ADAPTERS) {
  sourceConformance(adapter);
}

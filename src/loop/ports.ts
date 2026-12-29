import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails } from "../config/schema.js";

/**
 * The adapter ports the loop engine orchestrates. The engine depends only on
 * these interfaces (dependency inversion); the concrete Linear source, the
 * claude-code agent, and the gate runner implement them. Isolation is the
 * five-verb {@link Backend} from `../backend`; the agent and gate run their
 * commands through it, so they work the same on every backend.
 */

/** A unit of work drawn from a tracker. */
export interface WorkItem {
  /** Tracker identifier, e.g. "TJ-123". */
  id: string;
  title: string;
  url?: string;
  /**
   * The issue body, when the tracker has one. The agent runs with no network
   * tools, so it can never open `url`: this is the only route by which what the
   * issue actually says reaches the prompt. Absent when the tracker holds no
   * description, or holds only whitespace.
   */
  description?: string;
}

/** A comment on a tracker item (shape shared with PR comments). */
export interface Comment {
  /** Optional tracker comment identifier (e.g. Linear comment UUID). */
  id?: string;
  /** Optional parent comment identifier when this comment is a thread reply. */
  parentId?: string;
  /** True when the tracker thread is already resolved, if known. */
  resolved?: boolean;
  /** Author handle/name for display. */
  author: string;
  /** Immutable author identifier (e.g. email or user id) used for trust checks. */
  authorId?: string;
  body: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

/** Where work comes from (Linear, GitHub Issues, Beads). */
export interface Source {
  /** Items currently eligible for the factory, most-ready first. */
  listEligible(): Promise<WorkItem[]>;
  /**
   * Attempt to claim an item so no other run picks it up. Idempotent: returns
   * false if the item is already claimed (by this or another run).
   */
  claim(item: WorkItem): Promise<boolean>;
  comment(item: WorkItem, body: string): Promise<void>;
  /** Comments on the item, oldest-first, for the respond pass to fold in. */
  listComments(item: WorkItem): Promise<Comment[]>;
  /** Resolve a top-level comment thread on the tracker, when supported (e.g. Linear). */
  resolveComment?(commentId: string): Promise<void>;
  /** Hand the item back to a human (reassign) when a decision is needed. */
  reassignToHuman(item: WorkItem): Promise<void>;
  /**
   * Return the item to the eligible pool (e.g. after a failure, or after a
   * recurring item's `done` outcome so it can run again on its schedule).
   */
  reset(item: WorkItem): Promise<void>;
  /**
   * Optional identifiers (e.g. email, user id, or login) of the acting bot
   * account whose recurrence markers on tracker comments are trusted.
   */
  getTrustedAuthors?(): Promise<readonly string[]>;
  /**
   * Optional sub-issue listing under `parent`. When both `listSubIssues` and
   * `createSubIssue` are present, recurring items spawn an idempotent per-cycle
   * child sub-issue instead of linking PRs directly to the standing parent.
   */
  listSubIssues?(parent: WorkItem): Promise<WorkItem[]>;
  /** Optional sub-issue creation under `parent`. See {@link listSubIssues}. */
  createSubIssue?(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem>;
}

/** A sub-issue to create under a parent during triage. */
export interface SubIssueSpec {
  title: string;
  description?: string;
}

/**
 * Thrown by `Source.createSubIssue` when a tracker permanently refuses to
 * attach another sub-issue because the parent reached a hard sub-issue cap
 * (for example, GitHub's 100-sub-issue limit when no closed cycle child can be
 * detached). Transient errors (5xx, timeouts, rate limits) must never throw
 * this error so the engine retries instead of falling back to the parent.
 */
export class SubIssueLimitError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SubIssueLimitError";
  }
}

/**
 * A source that also supports the triage write operations. Kept separate from
 * {@link Source} so the run/respond loops never depend on issue-mutation verbs;
 * only `ghostrail triage` requires it.
 */
export interface TriageSource extends Source {
  /**
   * Sub-issues that already exist under `parent`. Lets triage resume without
   * duplicating work when a previous run failed partway.
   */
  listSubIssues(parent: WorkItem): Promise<WorkItem[]>;
  /** Create a sub-issue under `parent` (same team), unassigned. Returns its item. */
  createSubIssue(parent: WorkItem, spec: SubIssueSpec): Promise<WorkItem>;
  /** Record that `blocked` is blocked by `blocker`. */
  linkBlockedBy(blocked: WorkItem, blocker: WorkItem): Promise<void>;
  /** Mark the parent as handled by triage: unassign it so it leaves the queue. */
  markDecomposed(parent: WorkItem): Promise<void>;
}

/**
 * What one agent run spent, when the agent said. Intersected onto every outcome
 * rather than added to the "done" one: a failed or timed-out run still costs
 * money, and a ceiling that only counted successes would be easiest to overrun
 * exactly when things are going wrong.
 */
export interface AgentSpend {
  /** Undefined when the agent reported no cost. Never treated as zero. */
  costUsd?: number;
}

/** The outcome an agent reports after working an item. */
export type AgentOutcome = AgentSpend &
  (
    | {
        status: "done";
        summary: string;
        /** Conventional-commit type the agent chose (feat/fix/docs/...); sets the commit + PR title. */
        type?: string;
        /**
         * How a reviewer checks this change by hand. Absent when the agent did
         * not offer one, which is the norm for a repo whose scaffolded prompt
         * predates the field; the PR body then omits the section rather than
         * heading an empty one.
         */
        testPlan?: string;
      }
    | { status: "blocked"; questions: string }
    | {
        status: "failed";
        error: string;
        /**
         * Set true when the failure looks like flakiness rather than a wrong
         * change (a provisioning error, a timeout) — worth a cheaper retry
         * allowance than a red gate or an agent-reported failure. Absent (the
         * default) is treated as not transient. See `loop/retry.ts`.
         */
        transient?: boolean;
      }
    | {
        status: "noop";
        /**
         * Why nothing changed, in the agent's own words. Present when the agent
         * said so in its result document, or when it wrote no result at all and
         * the reason was recovered from its output envelope. Undefined only when
         * there was nothing to recover.
         */
        reason?: string;
      }
  );

/** Details of the failing gate step from a prior attempt. */
export interface RetryFailedStep {
  name: string;
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

/** Summary of one prior failed attempt carried into a retry. */
export interface RetryAttempt {
  /** 1-based attempt number in the current failure streak. */
  attempt: number;
  error?: string;
  failureKind?: "transient" | "persistent";
  failedStep?: RetryFailedStep;
}

/** Prior-attempt failure context handed to an agent when retrying a failed item. */
export interface RetryContext {
  /** 1-based number of the upcoming attempt (2 on the first retry). */
  attemptNumber: number;
  /** Prior failed attempts in the current failure streak, oldest first. */
  priorAttempts: RetryAttempt[];
}

/** Everything an agent needs to work one item in its provisioned workspace. */
export interface AgentContext {
  backend: Backend;
  workspace: Workspace;
  item: WorkItem;
  agent: AgentConfig;
  guardrails: Guardrails;
  /** Which factory pass is invoking the agent. Defaults to "resolve". */
  passKind?: "resolve" | "respond" | "triage" | "learn" | "release";
  /** Present on retries after one or more failed attempts; absent on the first attempt. */
  retryContext?: RetryContext;
}

/** The inner loop: a coding agent that only ever writes files in the workspace. */
export interface Agent {
  run(context: AgentContext): Promise<AgentOutcome>;
}

export interface GateStepResult {
  name: string;
  exitCode: number;
  durationMs: number;
  /** Bounded, redacted stdout captured when the step fails. Omitted on passing steps or when empty. */
  stdout?: string;
  /** Bounded, redacted stderr captured when the step fails. Omitted on passing steps or when empty. */
  stderr?: string;
}

export interface GateResult {
  passed: boolean;
  steps: GateStepResult[];
}

/** Inputs for one gate run in a provisioned workspace. */
export interface GateContext {
  backend: Backend;
  workspace: Workspace;
  commands: readonly string[];
  /** Per-command wall-clock cap. */
  timeoutMs?: number;
  /** Secret values to redact from captured failure output before returning it. */
  secrets?: readonly string[];
}

/** The oracle: runs the CI-mirror commands in the workspace, in order. */
export interface Gate {
  run(context: GateContext): Promise<GateResult>;
}

export interface PullRequest {
  number: number;
  url: string;
}

/**
 * The optional narrative parts of a factory pull request. These arrived as two
 * bare trailing strings, which is exactly the shape a caller transposes, so
 * they travel together and named.
 */
export interface PullRequestContent {
  /** Conventional-commit type; sets the commit and PR title. Falls back to the publisher's default. */
  commitType?: string;
  /** How a reviewer checks the change by hand. Omitted from the body when absent. */
  testPlan?: string;
  /**
   * Commit SHA captured right after provisioning and before the agent ran.
   * Anchors path-guardrail checks to an immutable commit the agent cannot move
   * or delete by mutating refs inside the workspace.
   */
  baseRef?: string;
}

/** Opens the pull request for a green run. Never merges. */
export interface Publisher {
  /** Open a PR for a green run. `commitType` overrides the default conventional-commit type. */
  openPullRequest(
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    content?: PullRequestContent,
  ): Promise<PullRequest>;
}

/** A single-holder lock (the `flock` analog) so only one run executes at a time. */
export interface Lock {
  /** Acquire the lock; returns false if it is already held. */
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}

/** Structured progress sink; a no-op logger is a valid default. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}

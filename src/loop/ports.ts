/**
 * The adapter ports the loop engine orchestrates. The engine depends only on
 * these interfaces (dependency inversion); the concrete Linear source, the
 * claude-code agent, the backends, the gate runner, and the publisher are
 * implemented against them in their own sub-issues.
 */

/** A unit of work drawn from a tracker. */
export interface WorkItem {
  /** Tracker identifier, e.g. "TJ-123". */
  id: string;
  title: string;
  url?: string;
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
  /** Hand the item back to a human (reassign) when a decision is needed. */
  reassignToHuman(item: WorkItem): Promise<void>;
  /** Return the item to the eligible pool (e.g. after a failure). */
  reset(item: WorkItem): Promise<void>;
}

/** An isolated working copy produced by a backend. */
export interface Workspace {
  /** Absolute path to the isolated working directory. */
  dir: string;
  /** Branch the work happens on. */
  branch: string;
}

/** Isolation backend (worktree, container, microVM, remote). */
export interface Backend {
  provision(item: WorkItem, baseBranch: string): Promise<Workspace>;
  teardown(workspace: Workspace): Promise<void>;
}

/** The outcome an agent reports after working an item. */
export type AgentOutcome =
  | { status: "done"; summary: string }
  | { status: "blocked"; questions: string }
  | { status: "failed"; error: string }
  | { status: "noop" };

/** The inner loop: a coding agent that only ever writes files in the workspace. */
export interface Agent {
  run(context: { item: WorkItem; workspace: Workspace }): Promise<AgentOutcome>;
}

export interface GateStepResult {
  name: string;
  exitCode: number;
  durationMs: number;
}

export interface GateResult {
  passed: boolean;
  steps: GateStepResult[];
}

/** The oracle: runs the CI-mirror commands in the workspace. */
export interface Gate {
  run(workspace: Workspace): Promise<GateResult>;
}

export interface PullRequest {
  number: number;
  url: string;
}

/** Opens the pull request for a green run. Never merges. */
export interface Publisher {
  openPullRequest(item: WorkItem, workspace: Workspace, summary: string): Promise<PullRequest>;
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

/**
 * The backend adapter contract: the isolation seam and the heart of
 * "optionality for back ends". Every backend (local-worktree, container,
 * and later Firecracker/E2B/remote) implements the same five verbs so the loop,
 * the agent, and the gate never care where a run physically executes.
 *
 * The five verbs from the research spec map onto this interface as:
 *   provision -> provision(), exec -> exec(), stream -> stream(),
 *   result    -> the resolved ExecResult, teardown -> teardown().
 */

/** How to create an isolated workspace for one item. */
export interface ProvisionSpec {
  /**
   * The source git repository: a local path OR a remote URL. A URL requires
   * `clone: true`. `git clone`/`git worktree` accept either form of local path.
   */
  repoPath: string;
  /** Existing ref to branch from (e.g. "main"). Ignored when `mode` is "attach". */
  baseBranch: string;
  /** The branch to work on: created when `mode` is "create", checked out when "attach". */
  branch: string;
  /**
   * "create" (default) makes a new `branch` off `baseBranch`; "attach" checks out
   * an existing `branch` (e.g. a PR's head branch, for the respond pass).
   */
  mode?: "create" | "attach";
  /**
   * When true, provision a **fresh full clone** of `repoPath` (which may be a
   * remote URL) into a throwaway directory, torn down after the run, so nothing
   * persists. When false/absent, local-worktree adds a worktree off an existing
   * local repo. The container backend always clones; this flag is for the local
   * backend.
   */
  clone?: boolean;
  /** Container image, for backends that need one. Ignored by local-worktree. */
  image?: string;
}

/** A provisioned, isolated working copy. Opaque handle addressed by `ref`. */
export interface Workspace {
  /** Unique id for this provisioning. */
  id: string;
  /** The backend kind that produced it. */
  backend: string;
  /**
   * How the backend addresses the workspace: a host directory for
   * local-worktree, a container name for container. Not assumed host-readable.
   */
  ref: string;
  /** The branch the work happens on. */
  branch: string;
}

export interface ExecOptions {
  /** Directory to run in, relative to the workspace root. */
  cwd?: string;
  /** Extra environment variables for the command. */
  env?: Record<string, string>;
  /** Kill the command and set `timedOut` after this many milliseconds. */
  timeoutMs?: number;
}

/** The outcome of running a command in a workspace (the "result" verb). */
export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** True when the command was killed for exceeding `timeoutMs`. */
  timedOut: boolean;
}

/** One line of streamed command output. */
export interface LogLine {
  stream: "stdout" | "stderr";
  text: string;
}

/** A pluggable isolation backend. */
export interface Backend {
  readonly kind: string;
  /** Create an isolated workspace on `spec.branch`, based on `spec.baseBranch`. */
  provision(spec: ProvisionSpec): Promise<Workspace>;
  /** Run a command to completion in the workspace and return its result. */
  exec(
    workspace: Workspace,
    command: readonly string[],
    options?: ExecOptions,
  ): Promise<ExecResult>;
  /** Like {@link Backend.exec}, but delivers each output line to `onLog` as it arrives. */
  stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options?: ExecOptions,
  ): Promise<ExecResult>;
  /** Destroy the workspace and its resources. Idempotent: a second call is a no-op. */
  teardown(workspace: Workspace): Promise<void>;
}

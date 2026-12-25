import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails, ReviewGateConfig } from "../config/schema.js";
import type { GlobalStore } from "../global/store.js";
import type { Agent, Gate, Lock, Logger, Source } from "../loop/ports.js";
import { GHOSTRAIL_MARKER, type GitHost, gitStageAllArgs } from "../publish/githost.js";
import { type PathGuardRules, assertStagedPathsAllowed } from "../publish/path-guard.js";
import type { EventSink } from "../store/events.js";
import type { CiFixQueueStore } from "./ci-fix-queue.js";
import type { GreenGateStore } from "./green-gate-store.js";
import type { RunLookup } from "./run-row.js";
import type { WatermarkStore } from "./store.js";

/** Where the respond pass drops the human feedback for the agent to read. */
export const FEEDBACK_PATH = ".ghostrail/feedback.md";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

export interface RespondDeps {
  repoPath: string;
  /** Optional `[factory].source` URL/path to clone from instead of `repoPath`. */
  repoSource?: string;
  host: GitHost;
  backend: Backend;
  agent: Agent;
  watermarks: WatermarkStore;
  /**
   * The factory's base branch, e.g. "main". Only consulted by the
   * resolve-conflicts-and-merge flow, to know what to merge into a PR branch
   * before merging the PR itself.
   */
  baseBranch: string;
  /**
   * The configured container image, carried through to every workspace this
   * pass provisions. Without it the container backend falls back to its own
   * default (`alpine:3`), which has no git, no node, and no claude, so every
   * respond pass died on the first command it ran (TJ-1680).
   */
  image?: string;
  /** Optional tracker source; when set, the respond pass also folds in new
   * tracker (e.g. Linear) comments on the PR's issue, not just PR comments. */
  source?: Source;
  /** Optional global store for staging shared artifacts into the workspace. */
  globalStore?: GlobalStore;
  /** Optional artifact names from `[artifacts]` to stage into the workspace. */
  artifacts?: readonly string[];
  /**
   * Optional CI-fix request queue. When set, a PR a human queued (via the board
   * or dashboard's "Fix CI" button) is picked up even with no fresh comments,
   * as long as its live PR status still shows a failing check. Omitted, every
   * PR is handled exactly as it was before this queue existed.
   */
  ciFixQueue?: CiFixQueueStore;
  /** Optional per-repo lock preventing concurrent passes from colliding. */
  lock?: Lock;
  /** Host path to the composed Claude profile, staged into the workspace. */
  claudeProfileDir?: string;
  logger?: Logger;
  /** Optional run-event sink (the store). Omit to record nothing. */
  events?: EventSink;
  /**
   * Optional read side of the same store, used to find the row an item
   * already has so a respond pass continues it instead of opening a sibling
   * (TJ-1665). Omitted, every pass starts a row of its own.
   */
  runs?: RunLookup;
  /** Optional per-PR green-gate state store. */
  greenGateStore?: GreenGateStore;
  /** Optional local gate runner verified before pushing a green-gate auto-fix. */
  gate?: Gate;
  /** Secret values to redact from persisted events and posted PR comments. */
  secrets?: readonly string[];
  /** Clock for green-gate settle-window evaluation; defaults to `new Date().toISOString()`. */
  now?: () => string;
}

export interface RespondConfig {
  /** Label that marks factory PRs, e.g. "ghostrail". */
  label: string;
  /** Bot logins whose comments are ignored. */
  selfLogins: readonly string[];
  /** Agent config for the respond prompt (its `prompt` is the respond template). */
  agent: AgentConfig;
  guardrails: Guardrails;
  /** Optional `[review]` green-gate configuration. */
  review?: ReviewGateConfig;
  /** Optional `[gate].commands` run before pushing respond or automated green-gate fixes. */
  gateCommands?: readonly string[];
  /** Optional GitHub author associations allowed to trigger respond actions. */
  allowedAssociations?: readonly string[];
  /** Optional author logins explicitly allowed regardless of authorAssociation. */
  allowedAuthors?: readonly string[];
  /** When true, react with :rocket: to handled GitHub comments and resolve handled top-level Linear threads after a successful push. */
  ack?: boolean;
  /** Optional glob allowlist enforced against staged files before committing. */
  allowedPaths?: readonly string[];
  /** Optional glob denylist enforced against staged files before committing. */
  forbiddenPaths?: readonly string[];
  /** When true, pass `-s` / `--signoff` to git commits and merge commits (for DCO repos). */
  signoff?: boolean;
}

export interface CommitOptions {
  /** When true, pass `-s` to `git commit` so git appends a `Signed-off-by` trailer. */
  signoff?: boolean;
}

export type RespondState = "responded" | "blocked" | "noop" | "failed";

export interface RespondResult {
  prNumber: number;
  state: RespondState;
  summary?: string;
}

/** Comment body ghostrail posts, always carrying the marker so it never re-reads its own. */
export function markedComment(body: string): string {
  return `${body}\n\n${GHOSTRAIL_MARKER}`;
}

/** Thrown by `commitAndPush` when a conflicted file still carries conflict markers after staging. */
export class UnresolvedConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnresolvedConflictError";
  }
}

/** Thrown by `commitAndPush` when `git commit` exits non-zero (distinct from transient push errors). */
export class GitCommitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitCommitError";
  }
}

/**
 * Commit (with `message`) and push the workspace's changes to its branch.
 * Returns false only when nothing is staged and no merge is in progress.
 * Throws when any previously conflicted file still contains conflict markers,
 * when staging/diff checks fail, or when `git commit` or `git push` exits
 * non-zero.
 */
export async function commitAndPush(
  backend: Backend,
  workspace: Workspace,
  message: string,
  knownConflictedPaths: readonly string[] = [],
  pathGuard?: PathGuardRules,
  trailers?: readonly string[],
  options?: CommitOptions,
): Promise<boolean> {
  // Capture conflicted paths BEFORE `git add -A`, because the agent edits
  // conflicted files in the working tree without running `git add` (and
  // `git add` clears the unmerged index stages). `-z` outputs NUL-delimited
  // raw paths without C-quoting non-ASCII filenames. Union with any
  // caller-supplied `knownConflictedPaths` in case the agent already ran
  // `git add` on a file that still carries conflict markers.
  const unmerged = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "diff", "-z", "--name-only", "--diff-filter=U"],
    { forwardEnv: false },
  );
  if (unmerged.exitCode !== 0) {
    throw new Error(
      `git diff -z --name-only --diff-filter=U failed: ${unmerged.stderr.trim() || unmerged.stdout.trim()}`,
    );
  }
  const unmergedPaths = unmerged.stdout.split("\0").filter((path) => path.length > 0);
  const conflictedPaths = Array.from(
    new Set([...knownConflictedPaths.filter((path) => path.length > 0), ...unmergedPaths]),
  );

  for (const args of gitStageAllArgs()) {
    const staged = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, ...args], {
      forwardEnv: false,
    });
    if (staged.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${staged.stderr.trim() || staged.stdout.trim()}`,
      );
    }
  }

  // Check ONLY the previously conflicted paths for leftover conflict markers.
  // `git diff --cached --check` flags 7-char `=======` lines (such as Markdown
  // or reST setext headings) as conflict markers, so when `--check` reports a
  // conflict marker we inspect the staged diff for real markers (`<<<<<<<`,
  // `>>>>>>>`, or diff3 `|||||||`) before rejecting.
  if (conflictedPaths.length > 0) {
    const markerCheck = await backend.exec(
      workspace,
      [
        "git",
        ...GIT_NO_HOOKS,
        "--literal-pathspecs",
        "diff",
        "--cached",
        "--check",
        "--",
        ...conflictedPaths,
      ],
      { forwardEnv: false },
    );
    if (markerCheck.exitCode !== 0) {
      const output = `${markerCheck.stdout}\n${markerCheck.stderr}`.trim();
      if (/conflict marker/i.test(output)) {
        const addedDiff = await backend.exec(
          workspace,
          [
            "git",
            ...GIT_NO_HOOKS,
            "--literal-pathspecs",
            "diff",
            "--cached",
            "-U0",
            "--",
            ...conflictedPaths,
          ],
          { forwardEnv: false },
        );
        if (addedDiff.exitCode !== 0) {
          throw new Error(
            `git diff --cached -U0 failed: ${addedDiff.stderr.trim() || addedDiff.stdout.trim()}`,
          );
        }
        if (/^\+(?:<{7}|>{7}|\|{7})(?:\s|$)/m.test(addedDiff.stdout)) {
          throw new UnresolvedConflictError(
            `cannot commit with leftover conflict markers: ${output}`,
          );
        }
      } else if (markerCheck.exitCode !== 2) {
        throw new Error(`git diff --cached --check failed: ${output}`);
      }
    }
  }

  const stagedDiff = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "diff", "--cached", "--quiet"],
    { forwardEnv: false },
  );
  if (stagedDiff.exitCode === 0) {
    // A merge resolved identically to HEAD has no staged diff against HEAD,
    // yet MERGE_HEAD is present and must still be committed as a merge commit.
    const mergeHead = await backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "rev-parse", "-q", "--verify", "MERGE_HEAD"],
      { forwardEnv: false },
    );
    if (mergeHead.exitCode !== 0) {
      return false;
    }
  } else if (stagedDiff.exitCode !== 1) {
    throw new Error(
      `git diff --cached --quiet failed: ${stagedDiff.stderr.trim() || stagedDiff.stdout.trim()}`,
    );
  }

  await assertStagedPathsAllowed(backend, workspace, pathGuard);

  const commitArgs = [
    "git",
    ...GIT_NO_HOOKS,
    "commit",
    ...(options?.signoff === true ? ["-s"] : []),
    "-m",
    message,
  ];
  const cleanedTrailers = trailers?.map((t) => t.trim()).filter((t) => t.length > 0) ?? [];
  if (cleanedTrailers.length > 0) {
    commitArgs.push("-m", cleanedTrailers.join("\n"));
  }
  const commit = await backend.exec(workspace, commitArgs, {
    forwardEnv: false,
  });
  if (commit.exitCode !== 0) {
    throw new GitCommitError(`git commit failed: ${commit.stderr.trim() || commit.stdout.trim()}`);
  }
  const push =
    backend.pushBranch !== undefined
      ? await backend.pushBranch(workspace, { branch: workspace.branch })
      : await backend.exec(
          workspace,
          ["git", ...GIT_NO_HOOKS, "-c", "credential.helper=", "push", "origin", workspace.branch],
          { forwardEnv: GIT_NETWORK_ENV },
        );
  if (push.exitCode !== 0) {
    throw new Error(`git push failed: ${push.stderr.trim() || push.stdout.trim()}`);
  }
  return true;
}

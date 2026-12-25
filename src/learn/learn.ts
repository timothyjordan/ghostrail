import { createHash, randomUUID } from "node:crypto";
import { readWorkspaceFile } from "../agent/runner.js";
import { writeWorkspaceFile } from "../backend/fs.js";
import { spawnCollect } from "../backend/proc.js";
import type { Backend, ExecResult, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails, LearnConfig, SourceKind } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import type { Agent, Gate, Lock, Logger, Source, WorkItem } from "../loop/ports.js";
import {
  type BranchPrSummary,
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  gitStageAllArgs,
} from "../publish/githost.js";
import {
  PathGuardrailError,
  assertStagedPathsAllowed,
  parseStagedPathsOutput,
} from "../publish/path-guard.js";
import { redactSecrets } from "../secrets/redact.js";
import { type EventSink, LEARN_RUN_KIND, emitEvent } from "../store/events.js";
import { gatherHumanComments } from "./comments.js";
import { type LearnCandidate, discoverLearnCandidates, matchesOnlyFilter } from "./discover.js";
import {
  computeGitFingerprint,
  computeInputsKey,
  formatLearnInputsMarker,
  isAlreadyHandled,
  isAlreadyHandledInGit,
} from "./idempotency.js";
import { detectPrivilegedChanges, formatPrivilegedWarningBanner } from "./privileged.js";
import {
  DEFAULT_LEARN_COMMENT_REFRESH_MS,
  DEFAULT_LEARN_DISCOVERY_TTL_MS,
  type LearnStateEntry,
  type LearnStateStore,
  MAX_DISCOVERY_CACHE_BYTES,
  type RecordedLearnState,
  shouldSkipRecordedOutcome,
} from "./store.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;
const LEARN_PASS_TRAILER_RE = /^Ghostrail-Pass:[ \t]*learn[ \t]*$/im;

/** Workspace-relative path where `learn` stages diff and comment context for the agent. */
export const LEARN_CONTEXT_PATH = ".ghostrail/learn-context.md";

/** Workspace-relative path where the learn agent writes a bulleted review summary for the PR body. */
export const LEARN_NOTES_PATH = ".ghostrail/learn-notes.md";

/** Distinct label applied to learn PRs so `respond` does not loop on them. */
export const LEARN_PR_LABEL = "ghostrail-learn";

const nullLogger: Logger = { info: () => {}, warn: () => {} };

function redact(text: string, secrets?: readonly string[]): string {
  return secrets !== undefined && secrets.length > 0 ? redactSecrets(text, secrets) : text;
}

export interface LearnDeps {
  repoPath: string;
  /** Optional `[factory].source` URL/path to clone from instead of `repoPath`. */
  source?: string;
  backend: Backend;
  agent: Agent;
  host: GitHost;
  /** Optional tracker source for fetching issue comments. */
  trackerSource?: Source;
  /** Optional gate runner (executed when `[learn].run_gate` is true and `[gate].commands` is non-empty). */
  gate?: Gate;
  baseBranch: string;
  image?: string;
  globalStore?: GlobalStore;
  artifacts?: readonly string[];
  claudeProfileDir?: string;
  logger?: Logger;
  events?: EventSink;
  /** Optional persistent per-key outcome store so noop/blocked/failed keys do not re-run every tick. */
  learnState?: LearnStateStore;
  /** How long handled candidates with unchanged git diffs skip comment polling (default 6h). */
  commentRefreshMs?: number;
  /** How long an unchanged ref-tip discovery snapshot stays cached (default 6h). */
  discoveryCacheTtlMs?: number;
  /** Optional clock override for deterministic backoff and cache refresh tests. */
  now?: () => number;
  secrets?: readonly string[];
  lock?: Lock;
}

export interface LearnRunConfig {
  learn: LearnConfig;
  /** Agent config with `[learn].prompt` already swapped into `agent.prompt`. */
  agent: AgentConfig;
  guardrails: Guardrails;
  gateCommands: readonly string[];
  sourceKind: SourceKind;
  /** Optional configured tracker team key (e.g. `"TJ"` for Linear) to filter tracker comment lookups. */
  sourceTeam?: string;
  ignoredAuthors: readonly string[];
  /** When true, pass `-s` to `git commit` so git appends a `Signed-off-by` trailer (for DCO repos). */
  signoff?: boolean;
}

export interface LearnTickOptions {
  /** Scan and compute keys without provisioning workspaces, invoking the agent, or opening PRs. */
  dryRun?: boolean;
  /** Optional substring filter matching candidate identifier or source file path. */
  only?: string;
}

export type LearnItemState = "learned" | "noop" | "blocked" | "failed" | "skipped";

export interface LearnItemResult {
  identifier: string;
  branch: string;
  key: string;
  state: LearnItemState;
  runId?: string;
  prNumber?: number;
  prUrl?: string;
  summary?: string;
  privilegedChanges?: string[];
}

export interface LearnTickResult {
  skipped: boolean;
  reason?: string;
  dryRun: boolean;
  items: LearnItemResult[];
}

async function resolveInspectionRef(repoPath: string, baseBranch: string): Promise<string> {
  await spawnCollect(["git", "-C", repoPath, ...GIT_NO_HOOKS, "fetch", "-q", "origin", baseBranch]);
  const remoteRef = `origin/${baseBranch}`;
  const check = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "rev-parse",
    "--verify",
    "--quiet",
    remoteRef,
  ]);
  return check.exitCode === 0 ? remoteRef : baseBranch;
}

async function resolveRefSha(repoPath: string, ref: string): Promise<string | undefined> {
  const res = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "rev-parse",
    "--verify",
    "--quiet",
    ref,
  ]);
  if (res.exitCode !== 0 || res.timedOut) return undefined;
  const sha = res.stdout.trim();
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}

function computeDiscoveryConfigHash(learn: LearnConfig): string {
  const normalized = {
    version: 1,
    lookbackDays: learn.lookbackDays,
    branchPrefix: learn.branchPrefix,
    targets: [...learn.targets].sort(),
    includePaths: [...(learn.includePaths ?? [])].sort(),
    excludePaths: [...(learn.excludePaths ?? [])].sort(),
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function estimateDiscoveryBytes(candidates: readonly LearnCandidate[]): number {
  let bytes = 0;
  for (const candidate of candidates) {
    for (const file of candidate.files) {
      bytes += file.baselineBlob.length + file.diff.length + file.path.length;
    }
  }
  return bytes;
}

type RemoteLearnBranchCheck =
  | { status: "missing" }
  | { status: "clean"; remoteSha: string }
  | { status: "manual"; remoteSha: string }
  | { status: "unverifiable"; reason: string };

/**
 * Inspect whether `origin/<branch>` already exists and, if so, check it against
 * `inspectionRef` for manual reviewer commits (any non-merge commit lacking
 * `Ghostrail-Pass: learn`) while capturing its exact tip SHA for a conditional
 * `--force-with-lease` push. Fails closed (`unverifiable`) when querying,
 * fetching, or inspecting the remote branch fails, or when an open PR's remote
 * branch is unexpectedly missing.
 */
async function inspectRemoteLearnBranch(
  repoPath: string,
  inspectionRef: string,
  branch: string,
  hasOpenPr: boolean,
  mergedHeadShas?: ReadonlySet<string>,
): Promise<RemoteLearnBranchCheck> {
  const lsRes = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "ls-remote",
    "--heads",
    "origin",
    `refs/heads/${branch}`,
  ]);
  if (lsRes.exitCode !== 0 || lsRes.timedOut) {
    return {
      status: "unverifiable",
      reason: lsRes.stderr.trim() || lsRes.stdout.trim() || "git ls-remote failed",
    };
  }
  if (lsRes.stdout.trim().length === 0) {
    if (hasOpenPr) {
      return {
        status: "unverifiable",
        reason: `remote branch ${branch} not found on origin`,
      };
    }
    return { status: "missing" };
  }

  const remoteRef = `refs/remotes/origin/${branch}`;
  const fetched = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "fetch",
    "-q",
    "origin",
    `+refs/heads/${branch}:${remoteRef}`,
  ]);
  if (fetched.exitCode !== 0 || fetched.timedOut) {
    return {
      status: "unverifiable",
      reason: fetched.stderr.trim() || fetched.stdout.trim() || "git fetch failed",
    };
  }
  const remoteSha = await resolveRefSha(repoPath, remoteRef);
  if (remoteSha === undefined) {
    return {
      status: "unverifiable",
      reason: `could not resolve ${remoteRef}`,
    };
  }
  // When no open PR exists and this exact remote tip already landed via a
  // merged PR (for example squash- or rebase-merged with branch auto-delete
  // disabled), overwriting it with `--force-with-lease` is safe.
  if (!hasOpenPr && mergedHeadShas?.has(remoteSha)) {
    return { status: "clean", remoteSha };
  }
  const logRes = await spawnCollect([
    "git",
    "-C",
    repoPath,
    ...GIT_NO_HOOKS,
    "log",
    "--no-merges",
    "--format=%H%x1f%b%x1e",
    `${inspectionRef}..${remoteSha}`,
  ]);
  if (logRes.exitCode !== 0 || logRes.timedOut) {
    return {
      status: "unverifiable",
      reason: logRes.stderr.trim() || logRes.stdout.trim() || "git log failed",
    };
  }
  for (const record of logRes.stdout.split("\x1e")) {
    const trimmed = record.replace(/^\r?\n/, "");
    if (trimmed.length === 0) continue;
    const parts = trimmed.split("\x1f");
    const sha = parts[0]?.trim() ?? "";
    const body = parts[1] ?? "";
    if (sha.length === 0) continue;
    if (!LEARN_PASS_TRAILER_RE.test(body)) {
      return { status: "manual", remoteSha };
    }
  }
  return { status: "clean", remoteSha };
}

function buildLearnContext(
  candidate: LearnCandidate,
  comments: readonly string[],
  targets: readonly string[],
): string {
  const lines: string[] = [
    `# Learn context for ${candidate.identifier}`,
    "",
    "You are analyzing human edits and review comments on completed work to propose",
    "generalizable improvements to this repository's factory instructions or configuration.",
    "",
    "## Allowed target files",
    "",
    "You may ONLY edit files matching `[learn].targets`:",
    ...targets.map((t) => `- \`${t}\``),
    "",
    "## Required outputs",
    "",
    `- Write a concise markdown bullet list summarizing each change you made and why to \`${LEARN_NOTES_PATH}\`.`,
    "- Write your structured status JSON to `.ghostrail/result.json` (`done` if you edited target files, `noop` if nothing generalized).",
    "- Do not run git commands or open PRs; Ghostrail handles git, gating, and PR publishing.",
    "",
    "## Source diffs (AI baseline vs latest human-eligible commit)",
    "",
  ];

  for (const file of candidate.files) {
    lines.push(
      `### \`${file.path}\` (${file.baselineSha.slice(0, 9)} -> ${file.latestSha.slice(0, 9)}, ${file.mode})`,
      "",
      "```diff",
      file.diff.trimEnd(),
      "```",
      "",
    );
  }

  lines.push("## Human review comments", "");
  if (comments.length === 0) {
    lines.push("(none)", "");
  } else {
    for (const comment of comments) {
      lines.push(comment, "");
    }
  }

  return lines.join("\n");
}

function buildLearnPrBody(options: {
  candidate: LearnCandidate;
  key: string;
  notes: string;
  commentCount: number;
  privilegedChanges: readonly string[];
}): string {
  const sections: string[] = [];
  const warning = formatPrivilegedWarningBanner(options.privilegedChanges);
  if (warning.length > 0) {
    sections.push(warning);
  }

  const fileBullets = options.candidate.files.map(
    (f) =>
      `- \`${f.path}\` (\`${f.baselineSha.slice(0, 9)}\` -> \`${f.latestSha.slice(0, 9)}\`, ${f.mode})`,
  );

  sections.push(
    [
      "Factory instruction revisions inferred from merged human edits and review comments.",
      "Review the diff and merge by hand when satisfied; Ghostrail never merges learn proposals automatically.",
    ].join(" "),
    [
      "**Source of learning**",
      `- Item: \`${options.candidate.identifier}\``,
      `- Human review comments analyzed: ${options.commentCount}`,
      ...fileBullets,
    ].join("\n"),
    ["**What changed and why**", options.notes.trim() || "(no summary written)"].join("\n"),
    "Regenerated automatically if additional human edits or review comments land for this item.",
    `${GHOSTRAIL_MARKER}\n${formatLearnInputsMarker(options.key)}`,
  );

  return sections.join("\n\n");
}

async function pushLearnBranch(
  backend: Backend,
  workspace: Workspace,
  expectedRemoteSha?: string,
): Promise<ExecResult> {
  if (backend.pushBranch !== undefined) {
    return backend.pushBranch(
      workspace,
      expectedRemoteSha !== undefined && expectedRemoteSha.length > 0
        ? { branch: workspace.branch, forceWithLease: expectedRemoteSha }
        : { branch: workspace.branch, force: false },
    );
  }
  const forceArgs =
    expectedRemoteSha !== undefined && expectedRemoteSha.length > 0
      ? [`--force-with-lease=refs/heads/${workspace.branch}:${expectedRemoteSha}`]
      : [];
  return backend.exec(
    workspace,
    [
      "git",
      ...GIT_NO_HOOKS,
      "-c",
      "credential.helper=",
      "push",
      ...forceArgs,
      "-u",
      "origin",
      workspace.branch,
    ],
    { forwardEnv: GIT_NETWORK_ENV },
  );
}

async function readGitObject(
  backend: Backend,
  workspace: Workspace,
  spec: string,
): Promise<string | undefined> {
  const res = await backend.exec(workspace, ["git", ...GIT_NO_HOOKS, "show", spec], {
    forwardEnv: false,
  });
  return res.exitCode === 0 && !res.timedOut ? res.stdout : undefined;
}

async function readWorkspaceHead(
  backend: Backend,
  workspace: Workspace,
): Promise<string | undefined> {
  const res = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", "HEAD"],
    {
      forwardEnv: false,
    },
  );
  if (res.exitCode !== 0 || res.timedOut) return undefined;
  const sha = res.stdout.trim();
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}

async function recordLearnOutcome(
  store: LearnStateStore | undefined,
  key: string,
  state: RecordedLearnState,
  prior: LearnStateEntry | undefined,
  nowMs: number,
  summary?: string,
): Promise<void> {
  if (store === undefined) return;
  const attempts = state === "failed" && prior?.state === "failed" ? prior.attempts + 1 : 1;
  try {
    await store.set(key, {
      state,
      updatedAt: nowMs,
      attempts,
      ...(summary === undefined ? {} : { summary }),
    });
  } catch {
    // State persistence is best-effort and never fails the run itself.
  }
}

async function processCandidate(
  deps: LearnDeps,
  config: LearnRunConfig,
  candidate: LearnCandidate,
  comments: readonly string[],
  key: string,
  inspectionRef: string,
  existingPr: OpenPr | undefined,
  mergedHeadShas?: ReadonlySet<string>,
): Promise<LearnItemResult> {
  const logger = deps.logger ?? nullLogger;
  let expectedRemoteSha: string | undefined;

  const remoteCheck = await inspectRemoteLearnBranch(
    deps.repoPath,
    inspectionRef,
    candidate.branch,
    existingPr !== undefined,
    mergedHeadShas,
  );
  if (remoteCheck.status === "unverifiable") {
    const detail = redact(remoteCheck.reason, deps.secrets);
    const targetDesc =
      existingPr !== undefined
        ? `open learn PR #${existingPr.number} remote branch`
        : `remote learn branch ${candidate.branch}`;
    const summary = `deferred: could not verify ${targetDesc} (${detail})`;
    logger.warn(`learn [${candidate.identifier}]: ${summary}; retrying on a later tick`);
    return {
      identifier: candidate.identifier,
      branch: candidate.branch,
      key,
      state: "skipped",
      ...(existingPr === undefined ? {} : { prNumber: existingPr.number, prUrl: existingPr.url }),
      summary,
    };
  }
  if (remoteCheck.status === "manual") {
    const targetDesc =
      existingPr !== undefined
        ? `open learn PR #${existingPr.number}`
        : `remote learn branch ${candidate.branch}`;
    const summary = `deferred: ${targetDesc} contains manual commits; refusing to overwrite`;
    logger.warn(
      `learn [${candidate.identifier}]: ${summary}; retrying once PR merges or branch clears`,
    );
    return {
      identifier: candidate.identifier,
      branch: candidate.branch,
      key,
      state: "skipped",
      ...(existingPr === undefined ? {} : { prNumber: existingPr.number, prUrl: existingPr.url }),
      summary,
    };
  }
  if (remoteCheck.status === "clean") {
    expectedRemoteSha = remoteCheck.remoteSha;
  }

  const runId = randomUUID();
  const item: WorkItem = {
    id: candidate.identifier,
    title: `Learn from ${candidate.identifier}`,
  };

  await emitEvent(deps.events, {
    type: "claimed",
    runId,
    ts: Date.now(),
    itemId: candidate.identifier,
    title: item.title,
    kind: LEARN_RUN_KIND,
  });

  let workspace: Workspace | undefined;
  try {
    workspace = await deps.backend.provision({
      repoPath: deps.source ?? deps.repoPath,
      baseBranch: deps.baseBranch,
      branch: candidate.branch,
      mode: "create",
      ...(deps.source === undefined ? {} : { clone: true }),
      ...(deps.image === undefined ? {} : { image: deps.image }),
      ...(deps.claudeProfileDir === undefined ? {} : { profileDir: deps.claudeProfileDir }),
    });

    if (
      deps.globalStore !== undefined &&
      deps.artifacts !== undefined &&
      deps.artifacts.length > 0
    ) {
      await stageArtifacts(deps.backend, workspace, deps.globalStore, deps.artifacts, logger);
    }

    await emitEvent(deps.events, {
      type: "provisioned",
      runId,
      ts: Date.now(),
      backend: workspace.backend,
      branch: workspace.branch,
    });

    const preAgentHead = await readWorkspaceHead(deps.backend, workspace);
    if (preAgentHead === undefined) {
      throw new Error("could not resolve workspace HEAD before invoking learn agent");
    }

    const contextMd = buildLearnContext(candidate, comments, config.learn.targets);
    await writeWorkspaceFile(deps.backend, workspace, LEARN_CONTEXT_PATH, contextMd);

    const outcome = await deps.agent.run({
      backend: deps.backend,
      workspace,
      item,
      agent: config.agent,
      guardrails: config.guardrails,
      passKind: "learn",
    });

    await emitEvent(deps.events, {
      type: "agent_finished",
      runId,
      ts: Date.now(),
      status: outcome.status,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
    });

    if (outcome.status === "blocked") {
      const summary = redact(outcome.questions, deps.secrets);
      await emitEvent(deps.events, {
        type: "outcome",
        runId,
        ts: Date.now(),
        state: "blocked",
        summary,
      });
      return {
        identifier: candidate.identifier,
        branch: candidate.branch,
        key,
        state: "blocked",
        runId,
        summary,
      };
    }

    if (outcome.status === "failed") {
      const error = redact(outcome.error, deps.secrets);
      await emitEvent(deps.events, {
        type: "outcome",
        runId,
        ts: Date.now(),
        state: "failed",
        error,
      });
      return {
        identifier: candidate.identifier,
        branch: candidate.branch,
        key,
        state: "failed",
        runId,
        summary: error,
      };
    }

    if (outcome.status === "noop") {
      const summary =
        outcome.reason === undefined ? undefined : redact(outcome.reason, deps.secrets);
      await emitEvent(deps.events, {
        type: "outcome",
        runId,
        ts: Date.now(),
        state: "noop",
        ...(summary === undefined ? {} : { summary }),
      });
      return {
        identifier: candidate.identifier,
        branch: candidate.branch,
        key,
        state: "noop",
        runId,
        ...(summary === undefined ? {} : { summary }),
      };
    }

    // Fail closed if the agent ran `git commit`, reset, or switched branches
    // directly: Ghostrail owns git commits so privileged-block and target-path
    // checks always evaluate against the exact pre-agent base.
    const postAgentHead = await readWorkspaceHead(deps.backend, workspace);
    if (postAgentHead !== preAgentHead) {
      throw new Error(
        `refusing to publish: learn agent moved HEAD from ${preAgentHead.slice(0, 9)} to ${postAgentHead?.slice(0, 9) ?? "unknown"}; Ghostrail owns commits`,
      );
    }

    const ws = workspace;
    const stageAndGuard = async (): Promise<{ empty: boolean; changedPaths: string[] }> => {
      const currentHead = await readWorkspaceHead(deps.backend, ws);
      if (currentHead !== preAgentHead) {
        throw new Error(
          `refusing to publish: HEAD moved from ${preAgentHead.slice(0, 9)} to ${currentHead?.slice(0, 9) ?? "unknown"}; Ghostrail owns commits`,
        );
      }

      for (const args of gitStageAllArgs()) {
        const staged = await deps.backend.exec(ws, ["git", ...GIT_NO_HOOKS, ...args], {
          forwardEnv: false,
        });
        if (staged.exitCode !== 0) {
          throw new Error(
            `git ${args.join(" ")} failed: ${staged.stderr.trim() || staged.stdout.trim()}`,
          );
        }
      }

      try {
        await assertStagedPathsAllowed(deps.backend, ws, {
          allowedPaths: config.learn.targets,
          baseBranch: deps.baseBranch,
          baseRef: preAgentHead,
        });
      } catch (error) {
        if (error instanceof PathGuardrailError && error.notAllowed.length > 0) {
          throw new Error(
            `refusing to commit staged paths violating learn path guardrails (outside [learn].targets: ${error.notAllowed.join(", ")})`,
          );
        }
        throw error;
      }

      const stagedQuiet = await deps.backend.exec(
        ws,
        ["git", ...GIT_NO_HOOKS, "diff", "--cached", "--quiet"],
        { forwardEnv: false },
      );
      if (stagedQuiet.exitCode === 0) {
        return { empty: true, changedPaths: [] };
      }
      if (stagedQuiet.exitCode !== 1) {
        throw new Error(
          `git diff --cached --quiet failed: ${stagedQuiet.stderr.trim() || stagedQuiet.stdout.trim()}`,
        );
      }

      const stagedNamesRes = await deps.backend.exec(
        ws,
        ["git", ...GIT_NO_HOOKS, "diff", "-z", "--cached", "--name-only", "--no-renames"],
        { forwardEnv: false },
      );
      if (stagedNamesRes.exitCode !== 0) {
        throw new Error(
          `git diff --cached --name-only failed: ${stagedNamesRes.stderr.trim() || stagedNamesRes.stdout.trim()}`,
        );
      }
      return { empty: false, changedPaths: parseStagedPathsOutput(stagedNamesRes.stdout) };
    };

    let staged = await stageAndGuard();
    if (staged.empty) {
      const summary = "no target changes proposed";
      await emitEvent(deps.events, {
        type: "outcome",
        runId,
        ts: Date.now(),
        state: "noop",
        summary,
      });
      return {
        identifier: candidate.identifier,
        branch: candidate.branch,
        key,
        state: "noop",
        runId,
        summary,
      };
    }

    if (config.learn.runGate && deps.gate !== undefined && config.gateCommands.length > 0) {
      const gateResult = await deps.gate.run({
        backend: deps.backend,
        workspace,
        commands: config.gateCommands,
        timeoutMs: config.guardrails.timeoutMs,
        ...(deps.secrets === undefined ? {} : { secrets: deps.secrets }),
      });
      for (const step of gateResult.steps) {
        await emitEvent(deps.events, {
          type: "gate_step",
          runId,
          ts: Date.now(),
          name: step.name,
          exitCode: step.exitCode,
          durationMs: step.durationMs,
          ...(step.stdout === undefined ? {} : { stdout: step.stdout }),
          ...(step.stderr === undefined ? {} : { stderr: step.stderr }),
        });
      }
      if (!gateResult.passed) {
        const failedSteps = gateResult.steps
          .filter((s) => s.exitCode !== 0)
          .map((s) => `\`${s.name}\` (exit ${s.exitCode})`)
          .join(", ");
        const error = redact(`gate failed: ${failedSteps}`, deps.secrets);
        await emitEvent(deps.events, {
          type: "outcome",
          runId,
          ts: Date.now(),
          state: "failed",
          error,
        });
        return {
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "failed",
          runId,
          summary: error,
        };
      }

      // Re-stage and re-validate after the gate passes so formatter/linter
      // auto-fixes are included in the commit and any out-of-target writes fail closed.
      staged = await stageAndGuard();
      if (staged.empty) {
        const summary = "no target changes remaining after gate";
        await emitEvent(deps.events, {
          type: "outcome",
          runId,
          ts: Date.now(),
          state: "noop",
          summary,
        });
        return {
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "noop",
          runId,
          summary,
        };
      }
    }

    const privilegedChanges = await detectPrivilegedChanges({
      changedPaths: staged.changedPaths,
      readBaseFile: (filePath) => readGitObject(deps.backend, ws, `${preAgentHead}:${filePath}`),
      readStagedFile: (filePath) => readGitObject(deps.backend, ws, `:${filePath}`),
    });

    const commitTitle = `learn: improve factory instructions from ${candidate.identifier}`;
    const commitTrailers = [
      "Ghostrail-Pass: learn",
      `Ghostrail-Item: ${candidate.identifier}`,
      `Inputs-SHA: ${key}`,
    ].join("\n");
    const commitRes = await deps.backend.exec(
      workspace,
      [
        "git",
        ...GIT_NO_HOOKS,
        "commit",
        ...(config.signoff === true ? ["-s"] : []),
        "-m",
        commitTitle,
        "-m",
        commitTrailers,
      ],
      { forwardEnv: false },
    );
    if (commitRes.exitCode !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr.trim() || commitRes.stdout.trim()}`);
    }

    const pushRes = await pushLearnBranch(deps.backend, workspace, expectedRemoteSha);
    if (pushRes.exitCode !== 0) {
      throw new Error(`git push failed: ${pushRes.stderr.trim() || pushRes.stdout.trim()}`);
    }

    const notesRaw = await readWorkspaceFile(deps.backend, workspace, LEARN_NOTES_PATH);
    const notes = redact(notesRaw?.trim() || outcome.summary, deps.secrets);
    const prBody = buildLearnPrBody({
      candidate,
      key,
      notes,
      commentCount: comments.length,
      privilegedChanges,
    });

    let prNumber: number;
    let prUrl: string;
    if (existingPr !== undefined && deps.host.editPrBody !== undefined) {
      await deps.host.editPrBody(existingPr.number, prBody);
      prNumber = existingPr.number;
      prUrl = existingPr.url;
      await emitEvent(deps.events, {
        type: "pr_opened",
        runId,
        ts: Date.now(),
        prNumber,
        prUrl,
      });
      logger.info(`learn [${candidate.identifier}]: updated PR #${prNumber} (${prUrl})`);
    } else {
      const opened = await deps.host.openPr({
        baseBranch: deps.baseBranch,
        headBranch: candidate.branch,
        title: commitTitle,
        body: prBody,
        labels: [LEARN_PR_LABEL],
        draft: false,
      });
      prNumber = opened.number;
      prUrl = opened.url;
      await emitEvent(deps.events, {
        type: "pr_opened",
        runId,
        ts: Date.now(),
        prNumber,
        prUrl,
      });
      logger.info(`learn [${candidate.identifier}]: opened PR #${prNumber} (${prUrl})`);
    }

    const summary = redact(outcome.summary, deps.secrets);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "learned",
      summary,
    });
    return {
      identifier: candidate.identifier,
      branch: candidate.branch,
      key,
      state: "learned",
      runId,
      prNumber,
      prUrl,
      summary,
      ...(privilegedChanges.length > 0 ? { privilegedChanges } : {}),
    };
  } catch (error) {
    const rawMessage =
      error instanceof PathGuardrailError || error instanceof Error ? error.message : String(error);
    const message = redact(rawMessage, deps.secrets);
    logger.warn(`learn [${candidate.identifier}]: failed: ${message}`);
    await emitEvent(deps.events, {
      type: "outcome",
      runId,
      ts: Date.now(),
      state: "failed",
      error: message,
    });
    return {
      identifier: candidate.identifier,
      branch: candidate.branch,
      key,
      state: "failed",
      runId,
      summary: message,
    };
  } finally {
    if (workspace !== undefined) {
      try {
        await deps.backend.teardown(workspace);
      } catch {
        // best-effort teardown
      }
    }
  }
}

async function recordCandidateCache(
  store: LearnStateStore | undefined,
  identifier: string,
  gitFingerprint: string,
  lastKey: string,
  checkedAt: number,
): Promise<void> {
  if (store?.setCandidate === undefined) return;
  try {
    await store.setCandidate(identifier, { gitFingerprint, lastKey, checkedAt });
  } catch {
    // Best-effort cache write; never fails the run.
  }
}

/**
 * Execute one `ghostrail learn` tick: discover merged items with eligible human
 * edits, check local git-fingerprint cache and GitHub/git idempotency, and
 * propose inward instruction PRs.
 */
export async function learnTick(
  deps: LearnDeps,
  config: LearnRunConfig,
  options: LearnTickOptions = {},
): Promise<LearnTickResult> {
  const logger = deps.logger ?? nullLogger;
  const dryRun = options.dryRun === true;
  const now = deps.now ?? (() => Date.now());
  const commentRefreshMs = deps.commentRefreshMs ?? DEFAULT_LEARN_COMMENT_REFRESH_MS;
  const discoveryCacheTtlMs = deps.discoveryCacheTtlMs ?? DEFAULT_LEARN_DISCOVERY_TTL_MS;

  if (!dryRun && deps.lock !== undefined) {
    const acquired = await deps.lock.acquire();
    if (!acquired) {
      logger.info("learn: another pass holds the lock; skipping");
      return { skipped: true, reason: "locked", dryRun, items: [] };
    }
  }

  try {
    const inspectionRef = await resolveInspectionRef(deps.repoPath, deps.baseBranch);
    const refSha = await resolveRefSha(deps.repoPath, inspectionRef);
    const configHash = computeDiscoveryConfigHash(config.learn);

    let allCandidates: LearnCandidate[] | undefined;
    if (refSha !== undefined && deps.learnState?.getDiscovery !== undefined) {
      const cachedDiscovery = await deps.learnState.getDiscovery();
      if (
        cachedDiscovery !== undefined &&
        cachedDiscovery.refSha === refSha &&
        cachedDiscovery.configHash === configHash &&
        now() - cachedDiscovery.discoveredAt < discoveryCacheTtlMs
      ) {
        allCandidates = cachedDiscovery.candidates;
      }
    }

    if (allCandidates === undefined) {
      allCandidates = await discoverLearnCandidates({
        repoPath: deps.repoPath,
        ref: inspectionRef,
        lookbackDays: config.learn.lookbackDays,
        targets: config.learn.targets,
        ...(config.learn.includePaths === undefined
          ? {}
          : { includePaths: config.learn.includePaths }),
        ...(config.learn.excludePaths === undefined
          ? {}
          : { excludePaths: config.learn.excludePaths }),
        branchPrefix: config.learn.branchPrefix,
      });

      if (
        !dryRun &&
        refSha !== undefined &&
        deps.learnState?.setDiscovery !== undefined &&
        estimateDiscoveryBytes(allCandidates) <= MAX_DISCOVERY_CACHE_BYTES
      ) {
        try {
          await deps.learnState.setDiscovery({
            refSha,
            configHash,
            discoveredAt: now(),
            candidates: allCandidates,
          });
        } catch {
          // Best-effort discovery cache write; never fails the run.
        }
      }
    }

    const candidates = allCandidates.filter((candidate) =>
      matchesOnlyFilter(candidate, options.only),
    );

    const items: LearnItemResult[] = [];
    let processedCount = 0;

    for (const candidate of candidates) {
      const checkNow = now();
      const gitFingerprint = computeGitFingerprint(candidate);

      // Cheap local pre-check: if git inputs are unchanged and we recently
      // checked comments/forge for a terminal or backing-off outcome, skip
      // without making any GitHub or tracker API calls.
      if (options.only === undefined && deps.learnState?.getCandidate !== undefined) {
        const cached = await deps.learnState.getCandidate(candidate.identifier);
        if (
          cached !== undefined &&
          cached.gitFingerprint === gitFingerprint &&
          checkNow - cached.checkedAt < commentRefreshMs
        ) {
          const cachedEntry = await deps.learnState.get(cached.lastKey);
          if (shouldSkipRecordedOutcome(cachedEntry, { now: checkNow })) {
            const reason = `cached ${cachedEntry?.state ?? "handled"} (${cached.lastKey})`;
            logger.info(`learn [${candidate.identifier}]: ${reason}; skipping`);
            items.push({
              identifier: candidate.identifier,
              branch: candidate.branch,
              key: cached.lastKey,
              state: "skipped",
              summary: reason,
            });
            continue;
          }
        }
      }

      const commentResult = await gatherHumanComments({
        identifier: candidate.identifier,
        sourceKind: config.sourceKind,
        ...(config.sourceTeam === undefined ? {} : { sourceTeam: config.sourceTeam }),
        ...(deps.trackerSource === undefined ? {} : { source: deps.trackerSource }),
        host: deps.host,
        ...(candidate.mergePrNumber === undefined
          ? {}
          : { mergePrNumber: candidate.mergePrNumber }),
        ignoredAuthors: config.ignoredAuthors,
        logger,
      });

      if (!commentResult.complete) {
        const reason = "deferred: incomplete comment fetch";
        logger.warn(`learn [${candidate.identifier}]: ${reason}; retrying on a later tick`);
        items.push({
          identifier: candidate.identifier,
          branch: candidate.branch,
          key: "",
          state: "skipped",
          summary: reason,
        });
        continue;
      }

      const comments = commentResult.comments;
      const key = computeInputsKey(candidate, comments);
      let branchPrs: readonly BranchPrSummary[] | undefined;
      let handled: boolean;
      let forgeCheckUnavailable = false;
      try {
        if (deps.host.listPrsByBranch !== undefined) {
          branchPrs = await deps.host.listPrsByBranch(candidate.branch);
        }
        handled = await isAlreadyHandled({
          host: deps.host,
          repoPath: deps.repoPath,
          ref: inspectionRef,
          branch: candidate.branch,
          key,
          ...(branchPrs === undefined ? {} : { branchPrs }),
        });
      } catch (error) {
        const detail = redact(error instanceof Error ? error.message : String(error), deps.secrets);
        if (!dryRun) {
          const reason = `deferred: idempotency PR check failed (${detail})`;
          logger.warn(`learn [${candidate.identifier}]: ${reason}; retrying on a later tick`);
          items.push({
            identifier: candidate.identifier,
            branch: candidate.branch,
            key,
            state: "skipped",
            summary: reason,
          });
          continue;
        }
        forgeCheckUnavailable = true;
        logger.warn(
          `learn [${candidate.identifier}]: forge PR check unavailable during dry-run (${detail}); checking git trailers only`,
        );
        handled = await isAlreadyHandledInGit(deps.repoPath, inspectionRef, key);
      }

      if (handled) {
        if (!dryRun) {
          const existingEntry = await deps.learnState?.get(key);
          await recordLearnOutcome(
            deps.learnState,
            key,
            "learned",
            existingEntry,
            now(),
            "already handled",
          );
          await recordCandidateCache(
            deps.learnState,
            candidate.identifier,
            gitFingerprint,
            key,
            now(),
          );
        }
        logger.info(`learn [${candidate.identifier}]: already handled (${key}); skipping`);
        items.push({
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "skipped",
          summary: "already handled",
        });
        continue;
      }

      const priorEntry = await deps.learnState?.get(key);
      if (shouldSkipRecordedOutcome(priorEntry, { now: now() })) {
        if (!dryRun) {
          await recordCandidateCache(
            deps.learnState,
            candidate.identifier,
            gitFingerprint,
            key,
            now(),
          );
        }
        const reason = `previously ${priorEntry?.state ?? "handled"} (${key})`;
        logger.info(`learn [${candidate.identifier}]: ${reason}; skipping`);
        items.push({
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "skipped",
          summary: reason,
        });
        continue;
      }

      if (dryRun) {
        const suffix = forgeCheckUnavailable ? " (forge PR check unavailable)" : "";
        const summary = `dry-run: would analyze ${candidate.files.length} file(s) and ${comments.length} comment(s)${suffix}`;
        logger.info(`learn [${candidate.identifier}]: ${summary}`);
        items.push({
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "skipped",
          summary,
        });
        continue;
      }

      if (processedCount >= config.learn.maxItemsPerRun) {
        logger.info(
          `learn: reached max_items_per_run (${config.learn.maxItemsPerRun}); deferring remaining candidates`,
        );
        break;
      }

      let existingPr: OpenPr | undefined;
      try {
        existingPr = await deps.host.findOpenPrByBranch(candidate.branch);
      } catch (error) {
        const detail = redact(error instanceof Error ? error.message : String(error), deps.secrets);
        const reason = `deferred: open PR lookup failed (${detail})`;
        logger.warn(`learn [${candidate.identifier}]: ${reason}; retrying on a later tick`);
        items.push({
          identifier: candidate.identifier,
          branch: candidate.branch,
          key,
          state: "skipped",
          summary: reason,
        });
        continue;
      }
      const mergedHeadShas = new Set<string>();
      if (branchPrs !== undefined) {
        for (const pr of branchPrs) {
          if (pr.state === "merged" && pr.headSha !== undefined && pr.headSha.length > 0) {
            mergedHeadShas.add(pr.headSha);
          }
        }
      }
      const result = await processCandidate(
        deps,
        config,
        candidate,
        comments,
        key,
        inspectionRef,
        existingPr,
        mergedHeadShas,
      );
      const finishedAt = now();
      if (result.state !== "skipped") {
        processedCount += 1;
        await recordLearnOutcome(
          deps.learnState,
          key,
          result.state,
          priorEntry,
          finishedAt,
          result.summary,
        );
        await recordCandidateCache(
          deps.learnState,
          candidate.identifier,
          gitFingerprint,
          key,
          finishedAt,
        );
      }
      items.push(result);
    }

    return { skipped: false, dryRun, items };
  } finally {
    if (!dryRun && deps.lock !== undefined) {
      await deps.lock.release();
    }
  }
}

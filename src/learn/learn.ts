import { randomUUID } from "node:crypto";
import { readWorkspaceFile } from "../agent/runner.js";
import { writeWorkspaceFile } from "../backend/fs.js";
import { spawnCollect } from "../backend/proc.js";
import type { Backend, ExecResult, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails, LearnConfig, SourceKind } from "../config/schema.js";
import { stageArtifacts } from "../global/stage.js";
import type { GlobalStore } from "../global/store.js";
import type { Agent, Gate, Lock, Logger, Source, WorkItem } from "../loop/ports.js";
import { GHOSTRAIL_MARKER, type GitHost, gitStageAllArgs } from "../publish/githost.js";
import {
  PathGuardrailError,
  assertStagedPathsAllowed,
  capturePreAgentHead,
  parseStagedPathsOutput,
} from "../publish/path-guard.js";
import { redactSecrets } from "../secrets/redact.js";
import { type EventSink, emitEvent } from "../store/events.js";
import { gatherHumanComments } from "./comments.js";
import { type LearnCandidate, discoverLearnCandidates } from "./discover.js";
import { computeInputsKey, formatLearnInputsMarker, isAlreadyHandled } from "./idempotency.js";
import { detectPrivilegedChanges, formatPrivilegedWarningBanner } from "./privileged.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;
const GIT_NETWORK_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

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
  ignoredAuthors: readonly string[];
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

async function pushLearnBranch(backend: Backend, workspace: Workspace): Promise<ExecResult> {
  if (backend.pushBranch !== undefined) {
    return backend.pushBranch(workspace, { branch: workspace.branch, force: true });
  }
  return backend.exec(
    workspace,
    [
      "git",
      ...GIT_NO_HOOKS,
      "-c",
      "credential.helper=",
      "push",
      "--force",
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

async function processCandidate(
  deps: LearnDeps,
  config: LearnRunConfig,
  candidate: LearnCandidate,
  comments: readonly string[],
  key: string,
): Promise<LearnItemResult> {
  const logger = deps.logger ?? nullLogger;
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
    kind: "learn",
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

    const preAgentHead = await capturePreAgentHead(deps.backend, workspace);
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

    for (const args of gitStageAllArgs()) {
      const staged = await deps.backend.exec(workspace, ["git", ...GIT_NO_HOOKS, ...args], {
        forwardEnv: false,
      });
      if (staged.exitCode !== 0) {
        throw new Error(
          `git ${args.join(" ")} failed: ${staged.stderr.trim() || staged.stdout.trim()}`,
        );
      }
    }

    // Enforce target path confinement before checking empty diff so agent-made
    // direct commits outside `targets` cannot slip past.
    await assertStagedPathsAllowed(deps.backend, workspace, {
      allowedPaths: config.learn.targets,
      baseBranch: deps.baseBranch,
      ...(preAgentHead === undefined ? {} : { baseRef: preAgentHead }),
    });

    const stagedQuiet = await deps.backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "diff", "--cached", "--quiet"],
      { forwardEnv: false },
    );
    if (stagedQuiet.exitCode === 0) {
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
    if (stagedQuiet.exitCode !== 1) {
      throw new Error(
        `git diff --cached --quiet failed: ${stagedQuiet.stderr.trim() || stagedQuiet.stdout.trim()}`,
      );
    }

    const stagedNamesRes = await deps.backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "diff", "-z", "--cached", "--name-only"],
      { forwardEnv: false },
    );
    if (stagedNamesRes.exitCode !== 0) {
      throw new Error(
        `git diff --cached --name-only failed: ${stagedNamesRes.stderr.trim() || stagedNamesRes.stdout.trim()}`,
      );
    }
    const changedPaths = parseStagedPathsOutput(stagedNamesRes.stdout);

    const ws = workspace;
    const privilegedChanges = await detectPrivilegedChanges({
      changedPaths,
      readBaseFile: (filePath) => readGitObject(deps.backend, ws, `HEAD:${filePath}`),
      readStagedFile: (filePath) => readGitObject(deps.backend, ws, `:${filePath}`),
    });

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
    }

    const commitTitle = `learn: improve factory instructions from ${candidate.identifier}`;
    const commitTrailers = [
      "Ghostrail-Pass: learn",
      `Ghostrail-Item: ${candidate.identifier}`,
      `Inputs-SHA: ${key}`,
    ].join("\n");
    const commitRes = await deps.backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "commit", "-m", commitTitle, "-m", commitTrailers],
      { forwardEnv: false },
    );
    if (commitRes.exitCode !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr.trim() || commitRes.stdout.trim()}`);
    }

    const pushRes = await pushLearnBranch(deps.backend, workspace);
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

    const existingPr = await deps.host.findOpenPrByBranch(candidate.branch);
    let prNumber: number;
    let prUrl: string;
    if (existingPr !== undefined && deps.host.editPrBody !== undefined) {
      await deps.host.editPrBody(existingPr.number, prBody);
      prNumber = existingPr.number;
      prUrl = existingPr.url;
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

/**
 * Execute one `ghostrail learn` tick: discover merged items with eligible human
 * edits, check GitHub/git idempotency, and propose inward instruction PRs.
 */
export async function learnTick(
  deps: LearnDeps,
  config: LearnRunConfig,
  options: LearnTickOptions = {},
): Promise<LearnTickResult> {
  const logger = deps.logger ?? nullLogger;
  const dryRun = options.dryRun === true;

  if (!dryRun && deps.lock !== undefined) {
    const acquired = await deps.lock.acquire();
    if (!acquired) {
      logger.info("learn: another pass holds the lock; skipping");
      return { skipped: true, reason: "locked", dryRun, items: [] };
    }
  }

  try {
    const inspectionRef = await resolveInspectionRef(deps.repoPath, deps.baseBranch);
    const candidates = await discoverLearnCandidates({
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
      ...(options.only === undefined ? {} : { onlyFilter: options.only }),
    });

    const items: LearnItemResult[] = [];
    let processedCount = 0;

    for (const candidate of candidates) {
      const comments = await gatherHumanComments({
        identifier: candidate.identifier,
        sourceKind: config.sourceKind,
        ...(deps.trackerSource === undefined ? {} : { source: deps.trackerSource }),
        host: deps.host,
        ...(candidate.mergePrNumber === undefined
          ? {}
          : { mergePrNumber: candidate.mergePrNumber }),
        ignoredAuthors: config.ignoredAuthors,
        logger,
      });

      const key = computeInputsKey(candidate, comments);
      const handled = await isAlreadyHandled({
        host: deps.host,
        repoPath: deps.repoPath,
        ref: inspectionRef,
        branch: candidate.branch,
        key,
      });

      if (handled) {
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

      if (dryRun) {
        const summary = `dry-run: would analyze ${candidate.files.length} file(s) and ${comments.length} comment(s)`;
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

      processedCount += 1;
      const result = await processCandidate(deps, config, candidate, comments, key);
      items.push(result);
    }

    return { skipped: false, dryRun, items };
  } finally {
    if (!dryRun && deps.lock !== undefined) {
      await deps.lock.release();
    }
  }
}

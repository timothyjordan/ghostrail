/**
 * Orchestrates `ghostrail doctor`: gathers facts (via the real probes, or
 * fakes injected through `deps`) and hands each to the matching pure check in
 * checks.ts, in the fixed order documented in specs/doctor-command.spec.md.
 */

import { access } from "node:fs/promises";
import { join } from "node:path";
import type { AgentConnector } from "../agent/connector.js";
import { getAgentConnector } from "../agent/registry.js";
import { checkIsolationPolicy } from "../backend/policy.js";
import { DEFAULT_CLAUDE_PINS, buildProposal } from "../claude-profile/index.js";
import type { ConfigError } from "../config/result.js";
import type { BackendKind, GhostrailConfig } from "../config/schema.js";
import { BUILT_IN_IGNORED_AUTHORS, resolveIgnoredAuthors } from "../respond/authors.js";
import type { RunRow } from "../store/events.js";
import {
  type AgentProbeOutcome,
  type ClaudeProbeResult,
  type GitHubProbeResult,
  type LinearProbeResult,
  type PromptField,
  checkAgentAuthCredential,
  checkAgentProbe,
  checkAgentsMd,
  checkBackend,
  checkCi,
  checkClaudeAuthCredential,
  checkClaudeProbe,
  checkClaudeProfile,
  checkConfig,
  checkGate,
  checkGithubCredential,
  checkGithubProbe,
  checkHistory,
  checkIsolationAdvisory,
  checkLinearCredential,
  checkLinearProbe,
  checkPrReview,
  checkPrompt,
  checkRespondIgnoreAuthors,
  checkVcs,
  classifyCredential,
} from "./checks.js";
import {
  isCommitted,
  isDockerAvailable,
  isImagePresent,
  probeAgentAuth,
  probeAgentsMd,
  probeCiWorkflows,
  probeClaudeAuth,
  probeGitHubAuth,
  probeLinearAuth,
  probePrCommentAuthors,
  probePrReviewers,
  probeRecentCheckRuns,
  probeVcs,
  readPackageScripts,
} from "./probes.js";
import type { DoctorCheck, DoctorReport } from "./types.js";

export interface DoctorRunOptions {
  /** The repo root: where prompt paths and package.json are resolved from. */
  repoPath: string;
  /**
   * Host directory the config was actually read from, when outside `repoPath`
   * (a greenroom directory). Prompts are resolved relative to this directory
   * instead of `repoPath`, and need not be committed to git.
   */
  promptSourceDir?: string;
  /** Resolved `owner/repo` slug for GitHub probes. */
  repoSlug?: string;
  /** The already-parsed (or failed) config. */
  config: { ok: true; value: GhostrailConfig } | { ok: false; errors: readonly ConfigError[] };
  /** The environment after the secrets loader's overrides are applied. */
  env: Record<string, string | undefined>;
  /** Skip the probes that cost money or take real wall-clock time. */
  quick: boolean;
  /** The ghostrail Claude profile dir, if one is in use. */
  claudeProfileDir?: string;
  /** The source `~/.claude` a profile would have been composed from. */
  claudeSourceHome: string;
  /** Skills requested via `--pin` at `claude-setup` time; defaults to its own default. */
  claudePins?: readonly string[];
  /** The repo's recent runs, newest first (already read from its store). */
  historyRows: readonly RunRow[];
}

/** Every probe `runDoctor` performs, overridable for tests. */
export interface DoctorDeps {
  isCommitted?: typeof isCommitted;
  readPackageScripts?: typeof readPackageScripts;
  isDockerAvailable?: typeof isDockerAvailable;
  isImagePresent?: typeof isImagePresent;
  probeAgentAuth?: typeof probeAgentAuth;
  probeClaudeAuth?: typeof probeClaudeAuth;
  probeGitHubAuth?: typeof probeGitHubAuth;
  probeLinearAuth?: typeof probeLinearAuth;
  probePrCommentAuthors?: typeof probePrCommentAuthors;
  probeVcs?: typeof probeVcs;
  probeCiWorkflows?: typeof probeCiWorkflows;
  probeRecentCheckRuns?: typeof probeRecentCheckRuns;
  probePrReviewers?: typeof probePrReviewers;
  probeAgentsMd?: typeof probeAgentsMd;
  buildClaudeProposal?: (
    sourceHome: string,
    profileDir: string,
    pins: readonly string[],
  ) => Promise<{ missingPins: string[] }>;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function runDoctor(
  options: DoctorRunOptions,
  deps: DoctorDeps = {},
): Promise<DoctorReport> {
  const isCommittedFn = deps.isCommitted ?? isCommitted;
  const readScripts = deps.readPackageScripts ?? readPackageScripts;
  const dockerAvailableFn = deps.isDockerAvailable ?? isDockerAvailable;
  const imagePresentFn = deps.isImagePresent ?? isImagePresent;
  const agentProbeFn = deps.probeAgentAuth ?? probeAgentAuth;
  const claudeProbeFn = deps.probeClaudeAuth ?? probeClaudeAuth;
  const githubProbeFn = deps.probeGitHubAuth ?? probeGitHubAuth;
  const linearProbeFn = deps.probeLinearAuth ?? probeLinearAuth;
  const prAuthorsFn = deps.probePrCommentAuthors ?? probePrCommentAuthors;
  const vcsProbeFn = deps.probeVcs ?? probeVcs;
  const ciWorkflowsFn = deps.probeCiWorkflows ?? probeCiWorkflows;
  const recentCheckRunsFn = deps.probeRecentCheckRuns ?? probeRecentCheckRuns;
  const prReviewersFn = deps.probePrReviewers ?? probePrReviewers;
  const agentsMdFn = deps.probeAgentsMd ?? probeAgentsMd;
  const proposalFn = deps.buildClaudeProposal ?? buildProposal;

  const checks: DoctorCheck[] = [checkConfig(options.config)];

  let backendKind: BackendKind = "local-worktree";
  let backendImage: string | undefined;
  let activeConnector: AgentConnector | undefined;

  const vcsFacts = await vcsProbeFn({
    repoPath: options.repoPath,
    env: options.env,
    quick: options.quick,
  });
  const githubTokenSet =
    classifyCredential(options.env.GH_TOKEN) === "set" ||
    classifyCredential(options.env.GITHUB_TOKEN) === "set";
  const githubTokenBlank =
    classifyCredential(options.env.GH_TOKEN) === "blank" ||
    classifyCredential(options.env.GITHUB_TOKEN) === "blank";
  const githubAuthUsable = !githubTokenBlank && (githubTokenSet || vcsFacts.githubAuthAvailable);

  if (options.config.ok) {
    const config = options.config.value;
    backendKind = config.backend.kind;
    backendImage = config.backend.image;
    activeConnector = getAgentConnector(config.agent.kind);
    const promptRoot = options.promptSourceDir ?? options.repoPath;
    const externalPrompt = options.promptSourceDir !== undefined;
    const promptFields: { field: PromptField; path: string | undefined }[] = [
      { field: "agent.prompt", path: config.agent.prompt },
      { field: "respond.prompt", path: config.respond?.prompt },
      { field: "triage.prompt", path: config.triage?.prompt },
      { field: "learn.prompt", path: config.learn?.prompt },
      { field: "release.prompt", path: config.release?.prompt },
    ];
    for (const { field, path } of promptFields) {
      if (path === undefined) continue;
      const exists = await pathExists(join(promptRoot, path));
      const committed = externalPrompt
        ? true
        : exists
          ? await isCommittedFn(options.repoPath, path)
          : false;
      checks.push(
        checkPrompt({
          field,
          path,
          exists,
          committed,
          ...(externalPrompt ? { external: true } : {}),
        }),
      );
    }

    const scripts = await readScripts(options.repoPath);
    checks.push(checkGate(config.gate.commands, scripts));

    // The bots that comment on factory PRs are only discoverable by asking
    // GitHub, so the probe is skipped in --quick and whenever it would fail
    // for want of a credential. An empty list then reads as "nothing seen",
    // which the check treats as nothing to warn about.
    const ignored = resolveIgnoredAuthors({
      sourceKind: config.source.kind,
      ...(config.respond === undefined ? {} : { configured: config.respond.ignoreAuthors }),
      ...(config.review === undefined ? {} : { reviewers: config.review.reviewers }),
      ...(options.env.GHOSTRAIL_SELF_LOGINS === undefined
        ? {}
        : { env: options.env.GHOSTRAIL_SELF_LOGINS }),
    });
    const unfilteredAuthors =
      options.quick || !githubAuthUsable
        ? []
        : await prAuthorsFn({
            repoPath: options.repoPath,
            label: "ghostrail",
            ignored,
            ...(options.repoSlug === undefined ? {} : { repoSlug: options.repoSlug }),
          });
    checks.push(
      checkRespondIgnoreAuthors({
        ignored,
        sourceHasKnownBot: BUILT_IN_IGNORED_AUTHORS[config.source.kind] !== undefined,
        unfilteredAuthors,
      }),
    );

    let dockerAvailable: boolean | undefined;
    let imagePresent: boolean | undefined;
    if (config.backend.kind === "container" && !options.quick) {
      dockerAvailable = await dockerAvailableFn();
      if (dockerAvailable && config.backend.image !== undefined) {
        imagePresent = await imagePresentFn(config.backend.image);
      }
    }
    checks.push(
      checkBackend({
        kind: config.backend.kind,
        image: config.backend.image,
        quick: options.quick,
        dockerAvailable,
        imagePresent,
      }),
    );

    if (activeConnector !== undefined) {
      const advisory = checkIsolationPolicy(config.backend, activeConnector);
      if (advisory.level === "warn") {
        checks.push(checkIsolationAdvisory(config.backend, activeConnector));
      }
    }
  }

  if (activeConnector === undefined || activeConnector.kind === "claude-code") {
    let missingPins: string[] = [];
    if (options.claudeProfileDir !== undefined) {
      const pins = options.claudePins ?? DEFAULT_CLAUDE_PINS;
      const proposal = await proposalFn(options.claudeSourceHome, options.claudeProfileDir, pins);
      missingPins = proposal.missingPins;
    }
    checks.push(
      checkClaudeProfile({ present: options.claudeProfileDir !== undefined, missingPins }),
    );
  }

  const isGitHubIssues = options.config.ok && options.config.value.source.kind === "github-issues";
  const anthropicApiKey = options.env.ANTHROPIC_API_KEY;
  const oauthToken = options.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (activeConnector === undefined || activeConnector.kind === "claude-code") {
    checks.push(checkClaudeAuthCredential(anthropicApiKey, oauthToken));
  } else {
    checks.push(checkAgentAuthCredential(activeConnector, options.env, backendKind));
  }
  if (!isGitHubIssues) {
    checks.push(checkLinearCredential(options.env.LINEAR_API_KEY));
  }
  checks.push(
    checkGithubCredential(options.env.GH_TOKEN, options.env.GITHUB_TOKEN, {
      required: isGitHubIssues,
      hostGhAuth: vcsFacts.githubAuthAvailable,
      backendKind,
      quick: options.quick,
    }),
  );

  if (activeConnector === undefined || activeConnector.kind === "claude-code") {
    const claudeAuthUsable =
      classifyCredential(anthropicApiKey) === "set" || classifyCredential(oauthToken) === "set";
    let claudeProbeResult: ClaudeProbeResult;
    if (!claudeAuthUsable) {
      claudeProbeResult = { kind: "not-run" };
    } else if (options.quick) {
      claudeProbeResult = { kind: "skipped" };
    } else {
      claudeProbeResult = await claudeProbeFn({
        backendKind,
        image: backendImage,
        env: options.env,
        ...(options.claudeProfileDir === undefined
          ? {}
          : { claudeProfileDir: options.claudeProfileDir }),
      });
    }
    checks.push(checkClaudeProbe(claudeProbeResult, backendKind));
  } else if (options.config.ok) {
    let agentProbeOutcome: AgentProbeOutcome;
    if (options.quick) {
      agentProbeOutcome = { kind: "skipped" };
    } else {
      const result = await agentProbeFn({
        connector: activeConnector,
        agent: options.config.value.agent,
        backendKind,
        image: backendImage,
        env: options.env,
      });
      agentProbeOutcome = { kind: "result", result };
    }
    checks.push(checkAgentProbe(activeConnector, agentProbeOutcome, backendKind));
  }

  if (isGitHubIssues && options.config.ok) {
    let githubProbeResult: GitHubProbeResult;
    if (githubTokenBlank) {
      githubProbeResult = {
        kind: "not-run",
        reason: "GH_TOKEN or GITHUB_TOKEN is set but empty",
      };
    } else if (options.quick) {
      githubProbeResult = { kind: "skipped" };
    } else if (!githubAuthUsable) {
      githubProbeResult = {
        kind: "not-run",
        reason: "neither GH_TOKEN nor GITHUB_TOKEN is set and `gh` is not authenticated",
      };
    } else {
      const source = options.config.value.source;
      const repoSlug = source.repo ?? options.repoSlug;
      githubProbeResult = await githubProbeFn({
        repoPath: options.repoPath,
        ...(repoSlug === undefined ? {} : { repoSlug }),
        eligible: source.eligible,
        env: options.env,
      });
    }
    checks.push(checkGithubProbe(githubProbeResult));
  } else {
    const linearKeyUsable = classifyCredential(options.env.LINEAR_API_KEY) === "set";
    let linearProbeResult: LinearProbeResult;
    if (!linearKeyUsable) {
      linearProbeResult = { kind: "not-run", reason: "LINEAR_API_KEY is not usable" };
    } else if (!options.config.ok) {
      // The real query needs the configured team/project/filter (TJ-1662), which
      // only exist once ghostrail.toml has parsed.
      linearProbeResult = {
        kind: "not-run",
        reason: "ghostrail.toml failed to parse; no team/project/filter to query",
      };
    } else if (options.quick) {
      linearProbeResult = { kind: "skipped" };
    } else {
      const source = options.config.value.source;
      linearProbeResult = await linearProbeFn({
        // Safe: linearKeyUsable is only true when the key is set to a non-empty value.
        apiKey: options.env.LINEAR_API_KEY as string,
        team: source.team,
        ...(source.project === undefined ? {} : { project: source.project }),
        eligible: source.eligible,
      });
    }
    checks.push(checkLinearProbe(linearProbeResult));
  }

  const openPr = options.config.ok ? options.config.value.output.openPr : true;
  const baseBranch = options.config.ok ? options.config.value.factory.baseBranch : "main";
  const configuredReviewers = options.config.ok
    ? (options.config.value.review?.reviewers ?? [])
    : [];

  checks.push(checkVcs({ ...vcsFacts, openPr, quick: options.quick }));

  const workflows = await ciWorkflowsFn(options.repoPath);
  const hasRecentCheckRuns =
    workflows.length === 0 && !options.quick && vcsFacts.githubAuthAvailable
      ? await recentCheckRunsFn({ repoPath: options.repoPath, baseBranch })
      : false;
  checks.push(checkCi({ workflows, hasRecentCheckRuns }));

  const detectedReviewers = await prReviewersFn({
    repoPath: options.repoPath,
    quick: options.quick,
    githubAuthAvailable: vcsFacts.githubAuthAvailable,
  });
  checks.push(checkPrReview({ configuredReviewers, detectedReviewers }));

  const agentsMdFacts = await agentsMdFn(options.repoPath);
  checks.push(checkAgentsMd(agentsMdFacts));

  checks.push(checkHistory(options.historyRows));

  return { checks };
}

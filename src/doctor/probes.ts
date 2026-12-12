/**
 * The I/O doctor's checks are built on: git, docker, a real `claude -p` call,
 * and a Linear GraphQL query. Each is a free function so `run.ts` can swap in a
 * fake for tests — nothing here is ever exercised by the test suite for real.
 */

import { randomUUID } from "node:crypto";
import { constants, access, readFile, readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import type { AgentConnector, AuthProbeResult } from "../agent/connector.js";
import { describeAgentFailure } from "../agent/failure.js";
import { ContainerBackend } from "../backend/container.js";
import { CONTAINER_PROFILE_DIR, DEFAULT_CONTAINER_IMAGE } from "../backend/docker.js";
import { spawnCollect } from "../backend/proc.js";
import type { ExecOptions, ExecResult } from "../backend/types.js";
import type { AgentConfig, BackendKind, EligibleFilter } from "../config/schema.js";
import { GhHost, type GhRunner } from "../publish/gh.js";
import { GHOSTRAIL_MARKER } from "../publish/githost.js";
import { redactSecrets } from "../secrets/redact.js";
import { ghIssuesApiEndpoint, parseViewerLogin } from "../source/github.js";
import {
  BOOTSTRAP_QUERY,
  ELIGIBLE_ISSUES_QUERY,
  LINEAR_ENDPOINT,
  buildIssueFilter,
  createFetchRequester,
} from "../source/linear.js";
import {
  type AgentsMdFacts,
  type ClaudeProbeResult,
  type GitHubProbeResult,
  type LinearProbeResult,
  type VcsFacts,
  classifyCredential,
} from "./checks.js";

/** Whether `relPath` is present in the repo's `HEAD` tree (not merely on disk). */
export async function isCommitted(repoPath: string, relPath: string): Promise<boolean> {
  const posixPath = relPath.split(sep).join("/");
  const result = await spawnCollect(["git", "-C", repoPath, "cat-file", "-e", `HEAD:${posixPath}`]);
  return result.exitCode === 0;
}

/** The repo's `package.json` `scripts` table, or undefined if there is none to read. */
export async function readPackageScripts(
  repoPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await readFile(join(repoPath, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { scripts?: unknown };
    if (parsed.scripts !== null && typeof parsed.scripts === "object") {
      return parsed.scripts as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** True if the Docker CLI and daemon are reachable. */
export function isDockerAvailable(): Promise<boolean> {
  return ContainerBackend.isAvailable();
}

/** True if `image` is present in the local Docker image store. */
export async function isImagePresent(image: string): Promise<boolean> {
  const result = await spawnCollect(["docker", "image", "inspect", image]);
  return result.exitCode === 0;
}

const PROBE_PROMPT = "Reply with exactly the single word: ok";
const DEFAULT_PROBE_TIMEOUT_MS = 30_000;

export interface ClaudeAuthProbeOptions {
  backendKind: BackendKind;
  /** The configured (or default) container image; ignored for a non-container backend. */
  image?: string;
  /** The environment to read ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN from. */
  env: Record<string, string | undefined>;
  /** The ghostrail Claude profile dir, if one is in use. */
  claudeProfileDir?: string;
  /** Container name when creating a staged container probe (`docker create --name`). */
  containerName?: string;
  timeoutMs?: number;
}

function forwardedClaudeAuth(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"] as const) {
    const value = env[key];
    if (value !== undefined && value.trim().length > 0) out[key] = value;
  }
  return out;
}

/** `-e KEY` flags for each forwarded env entry, in insertion order (values travel via child env). */
function dockerEnvFlags(env: Record<string, string>): string[] {
  const flags: string[] = [];
  for (const key of Object.keys(env)) flags.push("-e", key);
  return flags;
}

/**
 * The command (and its exec options) a `claude -p` auth probe would run for the
 * given backend: directly on the host for anything other than `container`,
 * inside a disposable `docker run --rm` for `container`. A container only ever
 * receives forwarded env vars, so a host-side login proves nothing about it.
 * Pure: builds the invocation, never runs it.
 */
export function claudeProbeInvocation(options: ClaudeAuthProbeOptions): {
  command: string[];
  execOptions: ExecOptions;
} {
  const forwarded = forwardedClaudeAuth(options.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const profileDir = options.claudeProfileDir;

  if (options.backendKind === "container") {
    const claudeArgs = [
      "claude",
      "-p",
      PROBE_PROMPT,
      "--output-format",
      "json",
      ...(profileDir === undefined
        ? []
        : ["--settings", `${CONTAINER_PROFILE_DIR}/.claude/settings.json`]),
    ];
    if (profileDir !== undefined) {
      return {
        command: [
          "docker",
          "create",
          ...(options.containerName === undefined ? [] : ["--name", options.containerName]),
          "-e",
          `HOME=${CONTAINER_PROFILE_DIR}`,
          "-e",
          `CLAUDE_CONFIG_DIR=${CONTAINER_PROFILE_DIR}/.claude`,
          ...dockerEnvFlags(forwarded),
          options.image ?? DEFAULT_CONTAINER_IMAGE,
          ...claudeArgs,
        ],
        execOptions: { env: forwarded, timeoutMs },
      };
    }
    return {
      command: [
        "docker",
        "run",
        "--rm",
        ...dockerEnvFlags(forwarded),
        options.image ?? DEFAULT_CONTAINER_IMAGE,
        ...claudeArgs,
      ],
      execOptions: { env: forwarded, timeoutMs },
    };
  }

  const claudeArgs = [
    "claude",
    "-p",
    PROBE_PROMPT,
    "--output-format",
    "json",
    ...(profileDir === undefined
      ? []
      : ["--settings", join(profileDir, ".claude", "settings.json")]),
  ];
  const localEnv: Record<string, string> =
    profileDir === undefined
      ? forwarded
      : {
          ...forwarded,
          HOME: profileDir,
          CLAUDE_CONFIG_DIR: join(profileDir, ".claude"),
        };
  return { command: claudeArgs, execOptions: { env: localEnv, timeoutMs } };
}

/** Run the probe {@link claudeProbeInvocation} builds, and classify the result. */
export async function probeClaudeAuth(
  options: ClaudeAuthProbeOptions,
  runImpl: typeof spawnCollect = spawnCollect,
): Promise<ClaudeProbeResult> {
  if (options.backendKind === "container" && options.claudeProfileDir !== undefined) {
    const containerName = options.containerName ?? `ghostrail-doctor-probe-${randomUUID()}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    let created = false;
    try {
      const { command, execOptions } = claudeProbeInvocation({ ...options, containerName });
      const createResult = await runImpl(command, execOptions);
      if (createResult.exitCode !== 0) {
        return {
          kind: "error",
          message: `could not stage Claude profile: ${describeAgentFailure(
            createResult.exitCode,
            createResult.stdout,
            createResult.stderr,
          )}`,
        };
      }
      created = true;
      const cpResult = await runImpl(
        [
          "docker",
          "cp",
          `${options.claudeProfileDir}/.`,
          `${containerName}:${CONTAINER_PROFILE_DIR}`,
        ],
        { timeoutMs },
      );
      if (cpResult.exitCode !== 0) {
        return {
          kind: "error",
          message: `could not stage Claude profile: ${describeAgentFailure(
            cpResult.exitCode,
            cpResult.stdout,
            cpResult.stderr,
          )}`,
        };
      }
      const startResult = await runImpl(["docker", "start", "-a", containerName], { timeoutMs });
      return interpretClaudeProbe(startResult);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { kind: "error", message: `could not stage Claude profile: ${message}` };
    } finally {
      if (created) {
        await runImpl(["docker", "rm", "-f", containerName]).catch(() => {});
      }
    }
  }

  const { command, execOptions } = claudeProbeInvocation(options);
  try {
    const result = await runImpl(command, execOptions);
    return interpretClaudeProbe(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "error", message };
  }
}

/** Classify a `claude -p` probe's raw result into a {@link ClaudeProbeResult}. */
export function interpretClaudeProbe(result: ExecResult): ClaudeProbeResult {
  if (result.exitCode === 0) return { kind: "ok" };
  const text = `${result.stdout}\n${result.stderr}`;
  if (/401/.test(text) && /invalid bearer token/i.test(text)) return { kind: "invalid-token" };
  return {
    kind: "error",
    message: describeAgentFailure(result.exitCode, result.stdout, result.stderr),
  };
}

export interface AgentAuthProbeOptions {
  connector: AgentConnector;
  agent: AgentConfig;
  backendKind: BackendKind;
  /** The configured (or default) container image; ignored for a non-container backend. */
  image?: string;
  /** Environment to forward connector authEnvVars from. */
  env: Record<string, string | undefined>;
  profileDir?: string;
  timeoutMs?: number;
}

/** Build the command and ExecOptions for a connector's headless auth probe. Pure. */
export function agentProbeInvocation(options: AgentAuthProbeOptions): {
  command: string[];
  execOptions: ExecOptions;
} {
  const inv = options.connector.buildProbeInvocation(
    options.agent,
    options.backendKind === "container" ? undefined : options.profileDir,
  );
  const forwarded: Record<string, string> = {};
  for (const key of options.connector.capabilities.authEnvVars) {
    const value = options.env[key];
    if (value !== undefined && value.trim().length > 0) forwarded[key] = value;
  }
  const mergedEnv = { ...forwarded, ...inv.env };
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  if (options.backendKind === "container") {
    const dockerArgs = ["docker", "run", "--rm"];
    if (inv.stdin !== undefined) dockerArgs.push("-i");
    dockerArgs.push(
      ...dockerEnvFlags(mergedEnv),
      options.image ?? DEFAULT_CONTAINER_IMAGE,
      ...inv.command,
    );
    return {
      command: dockerArgs,
      execOptions: {
        ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        timeoutMs,
        ...(inv.stdin === undefined ? {} : { stdin: inv.stdin }),
      },
    };
  }

  return {
    command: inv.command,
    execOptions: {
      ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
      timeoutMs,
      ...(inv.stdin === undefined ? {} : { stdin: inv.stdin }),
    },
  };
}

/** Run the active connector's probe invocation and classify the result. */
export async function probeAgentAuth(options: AgentAuthProbeOptions): Promise<AuthProbeResult> {
  const { command, execOptions } = agentProbeInvocation(options);
  const result = await spawnCollect(command, execOptions);
  return options.connector.classifyProbeResult(result);
}

export interface LinearProbeOptions {
  apiKey: string;
  /** The Linear team key (`[source].team`) the real query is scoped to. */
  team: string;
  /** Optional Linear project name (`[source].project`). */
  project?: string;
  /** The configured eligibility filter (`[source].eligible`). */
  eligible: EligibleFilter;
}

/** How many issues the probe query asks for: enough to prove the document runs, never more. */
const LINEAR_PROBE_FIRST = 1;

/**
 * Run the real eligible-issues query — the document `LinearSource.listEligible`
 * sends every tick, scoped to the configured team/project/filter — rather than
 * a stand-in, since a credential authenticating is not the same as that
 * document being valid GraphQL (TJ-1660). Reuses the same requester the
 * source module sends real traffic through, so a failure carries the response
 * body Linear sent (TJ-1661) instead of a bare status.
 */
export async function probeLinearAuth(
  options: LinearProbeOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<LinearProbeResult> {
  const request = createFetchRequester(options.apiKey, LINEAR_ENDPOINT, fetchImpl);
  try {
    let viewerId: string | undefined;
    if (options.eligible.assignee === "me") {
      const boot = await request(BOOTSTRAP_QUERY, { teamKey: options.team });
      const viewer = boot.viewer as { id?: unknown } | undefined;
      if (typeof viewer?.id === "string" && viewer.id.length > 0) {
        viewerId = viewer.id;
      }
    }
    const filter = buildIssueFilter(options.eligible, {
      teamKey: options.team,
      ...(options.project === undefined ? {} : { project: options.project }),
      ...(viewerId === undefined ? {} : { viewerId }),
    });
    await request(ELIGIBLE_ISSUES_QUERY, { filter, first: LINEAR_PROBE_FIRST });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/HTTP 401\b/.test(message) || /auth/i.test(message)) return { kind: "unauthorized" };
    return { kind: "error", message };
  }
  return { kind: "ok" };
}

export interface GitHubProbeOptions {
  /** Repo directory used as cwd when `gh` infers the repository. */
  repoPath: string;
  /** Optional `owner/repo` slug (`[source].repo` or resolved origin remote). */
  repoSlug?: string;
  /** The configured eligibility filter (`[source].eligible`). */
  eligible: EligibleFilter;
  /** Environment carrying `GH_TOKEN` / `GITHUB_TOKEN`. */
  env: Record<string, string | undefined>;
}

const GITHUB_PROBE_PER_PAGE = 1;

function githubAuthEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"] as const) {
    const value = env[key];
    if (value !== undefined && value.trim().length > 0) out[key] = value;
  }
  return out;
}

function classifyGitHubProbeError(message: string): GitHubProbeResult {
  if (
    /HTTP 401\b|bad credentials|requires authentication|not logged into|unauthorized/i.test(message)
  ) {
    return { kind: "unauthorized" };
  }
  return { kind: "error", message };
}

/**
 * Run the real GitHub Issues eligibility query (`per_page=1`) via `gh api`,
 * scoped to the configured repo and filter, rather than a presence check.
 */
export async function probeGitHubAuth(
  options: GitHubProbeOptions,
  runImpl?: GhRunner,
): Promise<GitHubProbeResult> {
  const authEnv = githubAuthEnv(options.env);
  const secrets = Object.values(authEnv);
  const run: GhRunner =
    runImpl ??
    ((args) =>
      spawnCollect(["gh", ...args], {
        cwd: options.repoPath,
        ...(Object.keys(authEnv).length > 0 ? { env: authEnv } : {}),
        timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      }));
  const repoPath = options.repoSlug ?? "{owner}/{repo}";

  try {
    let resolvedAssignee: string | undefined;
    if (options.eligible.assignee === "me") {
      const userRes = await run(["api", "user", "--jq", ".login"]);
      if (userRes.exitCode !== 0) {
        const raw = userRes.stderr.trim() || userRes.stdout.trim() || `exit ${userRes.exitCode}`;
        return classifyGitHubProbeError(redactSecrets(raw, secrets));
      }
      resolvedAssignee = parseViewerLogin(userRes.stdout);
      if (resolvedAssignee === undefined) {
        return { kind: "error", message: "could not resolve authenticated GitHub viewer login" };
      }
    }
    const endpoint = ghIssuesApiEndpoint(
      repoPath,
      options.eligible,
      1,
      GITHUB_PROBE_PER_PAGE,
      resolvedAssignee,
    );
    const result = await run(["api", endpoint]);
    if (result.exitCode !== 0) {
      const raw = result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`;
      return classifyGitHubProbeError(redactSecrets(raw, secrets));
    }
    return { kind: "ok" };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return classifyGitHubProbeError(redactSecrets(raw, secrets));
  }
}

/**
 * The distinct authors of comments on open factory PRs that the respond pass
 * would act on: not already ignored, and not ghostrail's own marked comments.
 * Lowercased and deduped, so it lines up with the resolved ignore list.
 *
 * Best-effort: any `gh` failure yields an empty list, because doctor reporting
 * "nothing to filter" is a far better outcome than doctor failing over a
 * diagnostic probe.
 */
export async function probePrCommentAuthors(options: {
  repoPath: string;
  label: string;
  ignored: readonly string[];
  repoSlug?: string;
}): Promise<string[]> {
  const runner = (args: readonly string[]): Promise<ExecResult> =>
    spawnCollect(["gh", ...args], { cwd: options.repoPath });
  const host = new GhHost(runner, options.repoSlug);
  const ignored = new Set(options.ignored.map((author) => author.toLowerCase()));
  const authors = new Set<string>();
  try {
    for (const pr of await host.listOpenPrs(options.label)) {
      for (const comment of await host.listComments(pr.number)) {
        const author = comment.author.toLowerCase();
        if (ignored.has(author)) continue;
        if (comment.body.includes(GHOSTRAIL_MARKER)) continue;
        authors.add(author);
      }
    }
  } catch {
    return [];
  }
  return [...authors];
}

/** Check git availability, origin remote, repo writability, and GitHub auth. */
export async function probeVcs(options: {
  repoPath: string;
  env: Record<string, string | undefined>;
  quick: boolean;
}): Promise<Omit<VcsFacts, "openPr">> {
  const gitVer = await spawnCollect(["git", "--version"]);
  const gitAvailable = gitVer.exitCode === 0;
  let hasOriginRemote = false;
  if (gitAvailable) {
    const remote = await spawnCollect([
      "git",
      "-C",
      options.repoPath,
      "remote",
      "get-url",
      "origin",
    ]);
    hasOriginRemote = remote.exitCode === 0 && remote.stdout.trim().length > 0;
  }
  let worktreeDirWritable = false;
  try {
    await access(options.repoPath, constants.W_OK);
    worktreeDirWritable = true;
  } catch {
    worktreeDirWritable = false;
  }
  const hasTokenEnv =
    classifyCredential(options.env.GH_TOKEN) === "set" ||
    classifyCredential(options.env.GITHUB_TOKEN) === "set";
  let githubAuthAvailable = hasTokenEnv;
  if (!githubAuthAvailable && !options.quick) {
    const auth = await spawnCollect(["gh", "auth", "status"], { cwd: options.repoPath });
    githubAuthAvailable = auth.exitCode === 0;
  }
  return {
    gitAvailable,
    hasOriginRemote,
    worktreeDirWritable,
    githubAuthAvailable,
  };
}

/** Discover CI workflow definition files on disk. */
export async function probeCiWorkflows(repoPath: string): Promise<string[]> {
  const found: string[] = [];
  const workflowsDir = join(repoPath, ".github", "workflows");
  try {
    const entries = await readdir(workflowsDir);
    for (const entry of entries.sort()) {
      if (entry.endsWith(".yml") || entry.endsWith(".yaml")) {
        found.push(`.github/workflows/${entry}`);
      }
    }
  } catch {
    // no .github/workflows directory
  }
  for (const single of [".gitlab-ci.yml", ".circleci/config.yml"]) {
    try {
      await access(join(repoPath, single));
      found.push(single);
    } catch {
      // absent
    }
  }
  return found;
}

/** Best-effort check for recent CI check runs on the repo's default branch. */
export async function probeRecentCheckRuns(options: {
  repoPath: string;
  baseBranch: string;
}): Promise<boolean> {
  try {
    const result = await spawnCollect(
      ["gh", "run", "list", "--branch", options.baseBranch, "--limit", "1", "--json", "databaseId"],
      { cwd: options.repoPath },
    );
    if (result.exitCode !== 0) return false;
    const parsed = JSON.parse(result.stdout) as unknown;
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

const KNOWN_REVIEWER_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: "roborev", pattern: /\broborev\b/i },
  { name: "coderabbitai[bot]", pattern: /\bcoderabbit/i },
  { name: "copilot", pattern: /\bcopilot[- ]?(?:code[- ]?)?review/i },
  { name: "greptile", pattern: /\bgreptile\b/i },
  { name: "sourcery", pattern: /\bsourcery\b/i },
  { name: "qodo", pattern: /\b(?:qodo|pr-agent)\b/i },
];

/**
 * Detect automated PR reviewers referenced in workflow files or seen on recent
 * PR reviews (when not `--quick` and GitHub auth is available).
 */
export async function probePrReviewers(options: {
  repoPath: string;
  quick: boolean;
  githubAuthAvailable: boolean;
}): Promise<string[]> {
  const detected = new Set<string>();
  const workflows = await probeCiWorkflows(options.repoPath);
  for (const rel of workflows) {
    try {
      const text = await readFile(join(options.repoPath, rel), "utf8");
      for (const { name, pattern } of KNOWN_REVIEWER_PATTERNS) {
        if (pattern.test(text)) detected.add(name);
      }
    } catch {
      // ignore unreadable workflow file
    }
  }

  if (!options.quick && options.githubAuthAvailable) {
    try {
      const result = await spawnCollect(
        ["gh", "pr", "list", "--state", "all", "--limit", "5", "--json", "reviews"],
        { cwd: options.repoPath },
      );
      if (result.exitCode === 0) {
        const prs = JSON.parse(result.stdout) as unknown;
        if (Array.isArray(prs)) {
          for (const pr of prs) {
            const reviews = (pr as { reviews?: unknown } | null)?.reviews;
            if (!Array.isArray(reviews)) continue;
            for (const review of reviews) {
              const login = (review as { author?: { login?: unknown } } | null)?.author?.login;
              if (typeof login !== "string") continue;
              for (const { name, pattern } of KNOWN_REVIEWER_PATTERNS) {
                if (pattern.test(login)) detected.add(name);
              }
            }
          }
        }
      }
    } catch {
      // best-effort
    }
  }

  return [...detected];
}

/** Check for AGENTS.md, .agents/reporig.json, and unattended precedence wording. */
export async function probeAgentsMd(repoPath: string): Promise<AgentsMdFacts> {
  let hasAgentsMd = false;
  let hasPrecedenceNote = false;
  try {
    const content = await readFile(join(repoPath, "AGENTS.md"), "utf8");
    hasAgentsMd = true;
    hasPrecedenceNote = /unattended\s+.*ghostrail|ghostrail\s+factory/i.test(content);
  } catch {
    hasAgentsMd = false;
  }
  let hasReporig = false;
  try {
    await access(join(repoPath, ".agents", "reporig.json"));
    hasReporig = true;
  } catch {
    hasReporig = false;
  }
  return { hasAgentsMd, hasReporig, hasPrecedenceNote };
}

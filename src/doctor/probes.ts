/**
 * The I/O doctor's checks are built on: git, docker, a real `claude -p` call,
 * and a Linear GraphQL query. Each is a free function so `run.ts` can swap in a
 * fake for tests — nothing here is ever exercised by the test suite for real.
 */

import { readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import type { AgentConnector, AuthProbeResult } from "../agent/connector.js";
import { describeAgentFailure } from "../agent/failure.js";
import { ContainerBackend } from "../backend/container.js";
import { DEFAULT_CONTAINER_IMAGE } from "../backend/docker.js";
import { spawnCollect } from "../backend/proc.js";
import type { ExecOptions, ExecResult } from "../backend/types.js";
import type { AgentConfig, BackendKind, EligibleFilter } from "../config/schema.js";
import { GhHost } from "../publish/gh.js";
import { GHOSTRAIL_MARKER } from "../publish/githost.js";
import {
  ELIGIBLE_ISSUES_QUERY,
  LINEAR_ENDPOINT,
  buildIssueFilter,
  createFetchRequester,
} from "../source/linear.js";
import type { ClaudeProbeResult, LinearProbeResult } from "./checks.js";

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

/** `-e KEY=VALUE` flags for each forwarded env entry, in insertion order. */
function dockerEnvFlags(env: Record<string, string>): string[] {
  const flags: string[] = [];
  for (const [key, value] of Object.entries(env)) flags.push("-e", `${key}=${value}`);
  return flags;
}

/**
 * The command (and its exec options) a `claude -p` auth probe would run for the
 * given backend: directly on the host for anything other than `container`,
 * inside a disposable `docker run --rm` for `container` — the whole point being
 * that a container only ever receives forwarded env vars, so a host-side login
 * proves nothing about it. Pure: builds the invocation, never runs it.
 */
export function claudeProbeInvocation(options: ClaudeAuthProbeOptions): {
  command: string[];
  execOptions: ExecOptions;
} {
  const forwarded = forwardedClaudeAuth(options.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const claudeArgs = ["claude", "-p", PROBE_PROMPT, "--output-format", "json"];

  if (options.backendKind === "container") {
    return {
      command: [
        "docker",
        "run",
        "--rm",
        ...dockerEnvFlags(forwarded),
        options.image ?? DEFAULT_CONTAINER_IMAGE,
        ...claudeArgs,
      ],
      execOptions: { timeoutMs },
    };
  }
  return { command: claudeArgs, execOptions: { env: forwarded, timeoutMs } };
}

/** Run the probe {@link claudeProbeInvocation} builds, and classify the result. */
export async function probeClaudeAuth(options: ClaudeAuthProbeOptions): Promise<ClaudeProbeResult> {
  const { command, execOptions } = claudeProbeInvocation(options);
  const result = await spawnCollect(command, execOptions);
  return interpretClaudeProbe(result);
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
  const filter = buildIssueFilter(options.eligible, {
    teamKey: options.team,
    ...(options.project === undefined ? {} : { project: options.project }),
  });
  try {
    await request(ELIGIBLE_ISSUES_QUERY, { filter, first: LINEAR_PROBE_FIRST });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/HTTP 401\b/.test(message) || /auth/i.test(message)) return { kind: "unauthorized" };
    return { kind: "error", message };
  }
  return { kind: "ok" };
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

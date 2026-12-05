import { readFile as readHostFile } from "node:fs/promises";
import { join } from "node:path";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails } from "../config/schema.js";
import type { Agent, AgentContext, AgentOutcome, AgentSpend } from "../loop/ports.js";
import { costFromJson, describeAgentFailure, describeSilentRun, spokenReason } from "./failure.js";
import { buildUnattendedPreamble } from "./preamble.js";
import { renderPrompt } from "./prompt.js";
import { parseAgentResult } from "./result.js";

/** Path, relative to the workspace root, where the agent writes its result. */
export const RESULT_PATH = ".ghostrail/result.json";

export interface ClaudeArgsOptions {
  /** The rendered prompt text (passed as the positional argument to `-p`). */
  prompt: string;
  /** Tools the agent may use; joined comma-separated for `--allowedTools`. */
  allowedTools: readonly string[];
  /** Directory to grant access to via `--add-dir` (the workspace root, "."). */
  addDir: string;
  /** `--output-format`; defaults to `json`. */
  outputFormat?: "text" | "json" | "stream-json";
  /** `--permission-mode`; defaults to `acceptEdits`. */
  permissionMode?: string;
  /** `--max-budget-usd`, when set. */
  maxBudgetUsd?: number;
  /** `--model`, when set. */
  model?: string;
  /** Explicit settings file for the run, passed as `--settings`. */
  settingsPath?: string;
}

/**
 * Build the `claude` CLI arguments (everything after the binary) for a headless
 * run. Flags confirmed against Claude Code: `-p` takes the prompt positionally,
 * `--allowedTools` is a single comma-separated value, and `--max-budget-usd`
 * caps spend. The argument order is fixed and deterministic.
 */
export function buildClaudeArgs(options: ClaudeArgsOptions): string[] {
  const args = [
    "-p",
    options.prompt,
    "--output-format",
    options.outputFormat ?? "json",
    "--permission-mode",
    options.permissionMode ?? "acceptEdits",
    "--add-dir",
    options.addDir,
  ];
  if (options.settingsPath !== undefined) {
    args.push("--settings", options.settingsPath);
  }
  if (options.allowedTools.length > 0) {
    args.push("--allowedTools", options.allowedTools.join(","));
  }
  if (options.maxBudgetUsd !== undefined) {
    args.push("--max-budget-usd", String(options.maxBudgetUsd));
  }
  if (options.model !== undefined) {
    args.push("--model", options.model);
  }
  return args;
}

/** Read a workspace file through the backend; undefined if it does not exist. */
async function readFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
): Promise<string | undefined> {
  const result = await backend.exec(workspace, ["cat", path]);
  return result.exitCode === 0 ? result.stdout : undefined;
}

/**
 * The claude-code headless agent adapter. Reads the prompt file from the
 * workspace, renders it with the item, and runs `claude -p` through the backend
 * so it executes wherever the workspace lives. The agent only ever writes files;
 * it reports its outcome by writing {@link RESULT_PATH}, which this adapter reads
 * and parses. Budget and timeout come from the guardrails.
 */
export class ClaudeCodeAgent implements Agent {
  /**
   * @param profileDir Optional ghostrail Claude profile. When set, the run uses
   * it as Claude's config home (via `HOME`/`CLAUDE_CONFIG_DIR`) and its
   * settings.json, so factory runs get the pinned skills/CLAUDE.md and never the
   * user's interactive config.
   * @param promptSourceDir Host directory to read the prompt file from, instead
   * of the provisioned workspace. Set only when the config actually in use was
   * found outside the repo (a greenroom directory): none of the backends carry
   * untracked host files into a fresh worktree/clone, so a prompt that is never
   * committed to the repo has to be read from the host directly. Left undefined
   * for the default case, which reads the prompt from the workspace exactly as
   * before.
   */
  constructor(
    private readonly profileDir?: string,
    private readonly promptSourceDir?: string,
  ) {}

  async run(context: AgentContext): Promise<AgentOutcome> {
    const { backend, workspace, item, agent, guardrails } = context;
    // Precedence matters. `workspace.profilePath` is the path in the BACKEND's
    // address space — the host dir for local-worktree, an in-container dir for
    // container — so it always wins. The constructor's host path is only a
    // fallback for a backend that shares the host filesystem and reports no
    // path; on an isolating backend it would point at nothing, which is why a
    // backend that stages a profile must report where it put it.
    const profileDir = workspace.profilePath ?? this.profileDir;

    const template = await this.readPrompt(backend, workspace, agent.prompt);
    if (template === undefined) {
      const from =
        this.promptSourceDir === undefined
          ? agent.prompt
          : join(this.promptSourceDir, agent.prompt);
      return { status: "failed", error: `could not read prompt file: ${from}` };
    }

    const agentsMdCheck = await backend.exec(workspace, ["test", "-f", "AGENTS.md"]);
    const preamble = buildUnattendedPreamble({
      passKind: context.passKind ?? "resolve",
      resultPath: RESULT_PATH,
      hasAgentsMd: agentsMdCheck.exitCode === 0,
    });
    const rendered = renderPrompt(template, item);

    const args = buildClaudeArgs({
      prompt: `${preamble}\n\n${rendered}`,
      allowedTools: agent.allowedTools,
      addDir: ".",
      // "unlimited" means no --max-budget-usd flag at all, not a very large one.
      ...(guardrails.budgetUsdPerItem === "unlimited"
        ? {}
        : { maxBudgetUsd: guardrails.budgetUsdPerItem }),
      ...(profileDir === undefined
        ? {}
        : { settingsPath: join(profileDir, ".claude", "settings.json") }),
    });

    const run = await backend.exec(workspace, ["claude", ...args], {
      timeoutMs: guardrails.timeoutMs,
      ...(profileDir === undefined
        ? {}
        : { env: { HOME: profileDir, CLAUDE_CONFIG_DIR: join(profileDir, ".claude") } }),
    });
    // Read once, before any return, and attached to every one of them. A run
    // that timed out or failed still spent money, and the tick's ceiling is
    // only honest if those count too. A partial envelope simply yields no cost,
    // which the caller charges as an assumption rather than as free.
    const spend = withSpend(costFromJson(run.stdout));

    if (run.timedOut) {
      return { ...spend, status: "failed", error: "agent timed out", transient: true };
    }

    const raw = await readFile(backend, workspace, RESULT_PATH);
    if (raw !== undefined && raw.trim().length > 0) {
      const outcome = parseAgentResult(raw);
      // The scaffolded prompts document a noop as `{"status":"noop"}` and say
      // nothing about a reason, so a well-behaved agent writes one without any.
      // Its closing statement is still in the envelope, and a repo that was
      // scaffolded before `reason` existed keeps its old prompt forever, so the
      // recovery has to work here and not only when the document is missing.
      if (outcome.status === "noop" && outcome.reason === undefined) {
        const spoken = spokenReason(run.stdout);
        if (spoken !== undefined) return { ...spend, status: "noop", reason: spoken };
      }
      return { ...spend, ...outcome };
    }
    if (run.exitCode !== 0) {
      return {
        ...spend,
        status: "failed",
        error: describeAgentFailure(run.exitCode, run.stdout, run.stderr),
        // A signal killed the agent from outside: nothing about the change it
        // was making is known to be wrong, so this counts against the transient
        // allowance and is retried, not against the one a bad change spends
        // (TJ-1700).
        ...(run.signal === undefined ? {} : { transient: true }),
      };
    }
    // A clean exit with no result document. This is still a noop, because
    // nothing was reported and nothing should be published, but it is not the
    // same event as an agent that deliberately wrote {"status":"noop"}. Carry
    // what the agent said so the two can be told apart after the fact.
    return { ...spend, status: "noop", reason: describeSilentRun(run.stdout, run.stderr) };
  }

  /**
   * Read the prompt template. From the host, under `promptSourceDir`, when one
   * is set (a greenroom directory); otherwise from the provisioned workspace,
   * exactly as ever. Never falls back from one to the other: a greenroom
   * directory that cannot supply the prompt is a configuration error, not a
   * reason to go looking for it somewhere the run's own branch might disagree
   * with.
   */
  private async readPrompt(
    backend: Backend,
    workspace: Workspace,
    promptPath: string,
  ): Promise<string | undefined> {
    if (this.promptSourceDir === undefined) {
      return readFile(backend, workspace, promptPath);
    }
    try {
      return await readHostFile(join(this.promptSourceDir, promptPath), "utf8");
    } catch {
      return undefined;
    }
  }
}

/** An optional cost as a spreadable object, so absent stays absent. */
function withSpend(costUsd: number | undefined): AgentSpend {
  return costUsd === undefined ? {} : { costUsd };
}

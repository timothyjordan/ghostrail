import { join } from "node:path";
import type { Backend, Workspace } from "../backend/types.js";
import type { AgentConfig, Guardrails } from "../config/schema.js";
import type { Agent, AgentContext, AgentOutcome } from "../loop/ports.js";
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
   */
  constructor(private readonly profileDir?: string) {}

  async run(context: AgentContext): Promise<AgentOutcome> {
    const { backend, workspace, item, agent, guardrails } = context;

    const template = await readFile(backend, workspace, agent.prompt);
    if (template === undefined) {
      return { status: "failed", error: `could not read prompt file: ${agent.prompt}` };
    }

    const args = buildClaudeArgs({
      prompt: renderPrompt(template, item),
      allowedTools: agent.allowedTools,
      addDir: ".",
      maxBudgetUsd: guardrails.budgetUsdPerItem,
      ...(this.profileDir === undefined
        ? {}
        : { settingsPath: join(this.profileDir, ".claude", "settings.json") }),
    });

    const run = await backend.exec(workspace, ["claude", ...args], {
      timeoutMs: guardrails.timeoutMs,
      ...(this.profileDir === undefined
        ? {}
        : { env: { HOME: this.profileDir, CLAUDE_CONFIG_DIR: join(this.profileDir, ".claude") } }),
    });
    if (run.timedOut) {
      return { status: "failed", error: "agent timed out" };
    }

    const raw = await readFile(backend, workspace, RESULT_PATH);
    if (raw !== undefined && raw.trim().length > 0) {
      return parseAgentResult(raw);
    }
    if (run.exitCode !== 0) {
      return { status: "failed", error: `claude exited ${run.exitCode}: ${run.stderr.trim()}` };
    }
    return { status: "noop" };
  }
}

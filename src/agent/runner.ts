import { readFile as readHostFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { Agent, AgentContext, AgentOutcome, AgentSpend } from "../loop/ports.js";
import type { AgentConnector } from "./connector.js";
import { describeAgentFailure, describeSilentRun } from "./failure.js";
import { buildUnattendedPreamble } from "./preamble.js";
import { renderPrompt } from "./prompt.js";
import { parseAgentResult } from "./result.js";

/** Path, relative to the workspace root, where the agent writes its result. */
export const RESULT_PATH = ".ghostrail/result.json";

/** Path, relative to the workspace root, where the rendered prompt is staged. */
export const PROMPT_PATH = ".ghostrail/prompt.md";

export interface CreateAgentOptions {
  /** Host path to a composed Claude profile (used only by `claude-code`). */
  profileDir?: string;
  /** Host directory to read prompt files from (greenroom configs). */
  promptSourceDir?: string;
  /** Optional preamble prepended to every rendered prompt (hook for unattended precedence). */
  promptPreamble?: string;
  /** Optional warning sink for runtime advisories such as unsupported budget caps. */
  onWarning?: (message: string) => void;
}

/** Read a workspace file through the backend; undefined if it does not exist. */
async function readWorkspaceFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
): Promise<string | undefined> {
  const result = await backend.exec(workspace, ["cat", path]);
  return result.exitCode === 0 ? result.stdout : undefined;
}

/** An optional cost as a spreadable object, so absent stays absent. */
function withSpend(costUsd: number | undefined): AgentSpend {
  return costUsd === undefined ? {} : { costUsd };
}

/**
 * Shared headless agent runner used by every {@link AgentConnector}.
 *
 * Handles prompt loading, rendering, `.ghostrail/prompt.md` staging, backend
 * execution, spend extraction, timeout handling, `.ghostrail/result.json`
 * parsing, and silent-run recovery so every connector behaves identically
 * across the factory loop.
 */
export class HeadlessAgentRunner implements Agent {
  private warnedBudget = false;

  constructor(
    readonly connector: AgentConnector,
    private readonly options: CreateAgentOptions = {},
  ) {}

  async run(context: AgentContext): Promise<AgentOutcome> {
    const { backend, workspace, item, agent, guardrails } = context;
    const profileDir = workspace.profilePath ?? this.options.profileDir;

    const promptPath =
      context.retryContext !== undefined && agent.retryPrompt !== undefined
        ? agent.retryPrompt
        : agent.prompt;
    const template = await this.readPrompt(backend, workspace, promptPath);
    if (template === undefined) {
      const from =
        this.options.promptSourceDir === undefined
          ? promptPath
          : join(this.options.promptSourceDir, promptPath);
      return { status: "failed", error: `could not read prompt file: ${from}` };
    }

    let preamble = this.options.promptPreamble;
    if (preamble === undefined) {
      const agentsMdCheck = await backend.exec(workspace, ["test", "-f", "AGENTS.md"]);
      preamble = buildUnattendedPreamble({
        passKind: context.passKind ?? "resolve",
        resultPath: RESULT_PATH,
        hasAgentsMd: agentsMdCheck.exitCode === 0,
      });
    }
    const rendered = renderPrompt(template, item, context.retryContext);
    const prompt = preamble.length === 0 ? rendered : `${preamble}\n\n${rendered}`;

    await writeWorkspaceFile(backend, workspace, PROMPT_PATH, prompt);

    if (
      !this.warnedBudget &&
      !this.connector.capabilities.supportsBudgetUsd &&
      typeof guardrails.budgetUsdPerItem === "number" &&
      Number.isFinite(guardrails.budgetUsdPerItem)
    ) {
      this.warnedBudget = true;
      this.options.onWarning?.(
        `agent "${this.connector.kind}" does not support an in-flight USD budget cap flag; budget caps are enforced via wall-clock timeout and post-run max_cost_usd_per_run when spend is reported`,
      );
    }

    const invocation = this.connector.buildInvocation({
      prompt,
      promptFilePath: PROMPT_PATH,
      workspaceDir: ".",
      agent,
      guardrails,
      ...(profileDir === undefined ? {} : { profileDir }),
    });

    const run = await backend.exec(workspace, invocation.command, {
      timeoutMs: guardrails.timeoutMs,
      ...(invocation.env === undefined ? {} : { env: invocation.env }),
      ...(invocation.stdin === undefined ? {} : { stdin: invocation.stdin }),
    });

    const parsed = this.connector.parseOutput(run);
    const spend = withSpend(parsed.costUsd);

    if (run.timedOut) {
      return { ...spend, status: "failed", error: "agent timed out", transient: true };
    }

    const raw = await readWorkspaceFile(backend, workspace, RESULT_PATH);
    if (raw !== undefined && raw.trim().length > 0) {
      const outcome = parseAgentResult(raw);
      if (outcome.status === "noop" && outcome.reason === undefined) {
        if (parsed.spokenReason !== undefined) {
          return { ...spend, status: "noop", reason: parsed.spokenReason };
        }
      }
      return { ...spend, ...outcome };
    }

    if (run.exitCode !== 0) {
      return {
        ...spend,
        status: "failed",
        error: parsed.failureSummary ?? describeAgentFailure(run.exitCode, run.stdout, run.stderr),
        ...(run.signal === undefined ? {} : { transient: true }),
      };
    }

    return {
      ...spend,
      status: "noop",
      reason: parsed.spokenReason ?? describeSilentRun(run.stdout, run.stderr),
    };
  }

  private async readPrompt(
    backend: Backend,
    workspace: Workspace,
    promptPath: string,
  ): Promise<string | undefined> {
    if (this.options.promptSourceDir === undefined) {
      return readWorkspaceFile(backend, workspace, promptPath);
    }
    try {
      return await readHostFile(join(this.options.promptSourceDir, promptPath), "utf8");
    } catch {
      return undefined;
    }
  }
}

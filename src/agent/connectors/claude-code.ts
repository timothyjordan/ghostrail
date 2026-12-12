import { join } from "node:path";
import type { ExecResult } from "../../backend/types.js";
import type { AgentConfig } from "../../config/schema.js";
import type {
  AgentCapabilities,
  AgentConnector,
  AgentInvocation,
  AuthProbeResult,
  ConnectorInvocationOptions,
  ConnectorOutput,
} from "../connector.js";
import { costFromJson, describeAgentFailure, spokenReason } from "../failure.js";

const PROBE_PROMPT = "Reply with exactly the single word: ok";

export interface ClaudeArgsOptions {
  /** The rendered prompt text (passed as the positional argument to `-p`). */
  prompt: string;
  /** Tools the agent may use; joined comma-separated for `--allowedTools`. */
  allowedTools: readonly string[];
  /** Tools the agent must not use; joined comma-separated for `--disallowedTools`. */
  disallowedTools?: readonly string[];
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
  /** Extra CLI flags appended verbatim after connector-managed flags. */
  extraArgs?: readonly string[];
}

/**
 * Build the `claude` CLI arguments (everything after the binary) for a headless
 * run. Flags confirmed against Claude Code: `-p` takes the prompt positionally,
 * `--allowedTools` and `--disallowedTools` are single comma-separated values,
 * and `--max-budget-usd` caps spend. The argument order is fixed and deterministic.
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
  if (options.disallowedTools !== undefined && options.disallowedTools.length > 0) {
    args.push("--disallowedTools", options.disallowedTools.join(","));
  }
  if (options.maxBudgetUsd !== undefined) {
    args.push("--max-budget-usd", String(options.maxBudgetUsd));
  }
  if (options.model !== undefined) {
    args.push("--model", options.model);
  }
  if (options.extraArgs !== undefined && options.extraArgs.length > 0) {
    args.push(...options.extraArgs);
  }
  return args;
}

const CAPABILITIES: AgentCapabilities = {
  selfSandboxed: true,
  supportsBudgetUsd: true,
  supportsAllowedTools: true,
  supportsDisallowedTools: true,
  supportsModel: true,
  defaultBinary: "claude",
  authEnvVars: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
};

export const claudeCodeConnector: AgentConnector = {
  kind: "claude-code",
  capabilities: CAPABILITIES,

  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation {
    const binary = options.agent.binary ?? CAPABILITIES.defaultBinary;
    const args = buildClaudeArgs({
      prompt: options.prompt,
      allowedTools: options.agent.allowedTools,
      ...(options.agent.disallowedTools === undefined
        ? {}
        : { disallowedTools: options.agent.disallowedTools }),
      addDir: options.workspaceDir,
      ...(options.guardrails.budgetUsdPerItem === "unlimited"
        ? {}
        : { maxBudgetUsd: options.guardrails.budgetUsdPerItem }),
      ...(options.agent.model === undefined ? {} : { model: options.agent.model }),
      ...(options.profileDir === undefined
        ? {}
        : { settingsPath: join(options.profileDir, ".claude", "settings.json") }),
      ...(options.agent.extraArgs === undefined ? {} : { extraArgs: options.agent.extraArgs }),
    });
    return {
      command: [binary, ...args],
      ...(options.profileDir === undefined
        ? {}
        : {
            env: {
              HOME: options.profileDir,
              CLAUDE_CONFIG_DIR: join(options.profileDir, ".claude"),
            },
          }),
    };
  },

  parseOutput(result: ExecResult): ConnectorOutput {
    const costUsd = costFromJson(result.stdout);
    const spoken = spokenReason(result.stdout);
    const failureSummary =
      result.exitCode !== 0
        ? describeAgentFailure(result.exitCode, result.stdout, result.stderr)
        : undefined;
    return {
      ...(costUsd === undefined ? {} : { costUsd }),
      ...(spoken === undefined ? {} : { spokenReason: spoken }),
      ...(failureSummary === undefined ? {} : { failureSummary }),
    };
  },

  buildProbeInvocation(agent: AgentConfig, profileDir?: string): AgentInvocation {
    const binary = agent.binary ?? CAPABILITIES.defaultBinary;
    return {
      command: [binary, "-p", PROBE_PROMPT, "--output-format", "json"],
      ...(profileDir === undefined
        ? {}
        : {
            env: {
              HOME: profileDir,
              CLAUDE_CONFIG_DIR: join(profileDir, ".claude"),
            },
          }),
    };
  },

  classifyProbeResult(result: ExecResult): AuthProbeResult {
    if (result.exitCode === 0) {
      return { status: "pass", detail: "claude -p answered" };
    }
    const text = `${result.stdout}\n${result.stderr}`;
    if (/401/.test(text) && /invalid bearer token/i.test(text)) {
      return {
        status: "fail",
        detail: "claude -p failed: 401 Invalid bearer token",
        fix: "the token is expired or revoked; run `claude setup-token`",
      };
    }
    if (result.exitCode === 127 || /ENOENT|command not found/i.test(text)) {
      return {
        status: "fail",
        detail: "claude CLI binary not found on PATH",
        fix: "install Claude Code or set [agent].binary in ghostrail.toml",
      };
    }
    return {
      status: "fail",
      detail: describeAgentFailure(result.exitCode, result.stdout, result.stderr),
    };
  },
};

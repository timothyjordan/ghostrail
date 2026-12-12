import type { ExecResult } from "../backend/types.js";
import type { AgentConfig, AgentKind, Guardrails } from "../config/schema.js";

export interface AgentCapabilities {
  /** True when the agent CLI manages its own sandbox and does not need a container wrapper. */
  readonly selfSandboxed: boolean;
  /** True when the CLI accepts a per-run USD budget cap flag. */
  readonly supportsBudgetUsd: boolean;
  /** True when the CLI accepts an explicit tool allowlist flag. */
  readonly supportsAllowedTools: boolean;
  /** True when the CLI accepts an explicit tool denylist flag. */
  readonly supportsDisallowedTools: boolean;
  /** True when the CLI accepts a model override flag. */
  readonly supportsModel: boolean;
  /** Default executable name resolved on PATH when `agent.binary` is unset. */
  readonly defaultBinary: string;
  /** Environment variable names checked by `doctor` for credential presence. */
  readonly authEnvVars: readonly string[];
}

export interface ConnectorInvocationOptions {
  /** Fully rendered prompt text (including unattended-factory preamble when set). */
  prompt: string;
  /** Workspace-relative path where the rendered prompt is staged (".ghostrail/prompt.md"). */
  promptFilePath: string;
  /** Workspace-relative directory to grant access to (always "."). */
  workspaceDir: string;
  /** Agent config section from `ghostrail.toml`. */
  agent: AgentConfig;
  /** Guardrails for budget and timeout. */
  guardrails: Guardrails;
  /** Optional backend-space profile dir (used by `claude-code` when present). */
  profileDir?: string;
}

export interface AgentInvocation {
  /** Full argv array, starting with the binary. Spawned directly, never via a shell. */
  command: string[];
  /** Optional extra environment variables for the child process. */
  env?: Record<string, string>;
  /** Optional prompt or payload written to the child process stdin. */
  stdin?: string;
}

export interface ConnectorOutput {
  /** Reported spend in USD, if emitted by the CLI. Undefined when unknown. */
  costUsd?: number;
  /** Short human-readable summary recovered from stdout/stderr for silent noops. */
  spokenReason?: string;
  /** Normalized failure message when the process exits non-zero without a result file. */
  failureSummary?: string;
}

export interface AuthProbeResult {
  status: "pass" | "warn" | "fail";
  detail: string;
  fix?: string;
}

export interface AgentConnector {
  readonly kind: AgentKind;
  readonly capabilities: AgentCapabilities;
  /** Build deterministic argv, env, and optional stdin for one headless run. Pure. */
  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation;
  /** Parse connector-specific stdout/stderr for spend, silent reason, and failures. Pure. */
  parseOutput(result: ExecResult): ConnectorOutput;
  /** Build a minimal read-only probe command for `ghostrail doctor`. Pure. */
  buildProbeInvocation(agent: AgentConfig, profileDir?: string): AgentInvocation;
  /** Interpret the probe's ExecResult into a doctor check outcome. Pure. */
  classifyProbeResult(result: ExecResult): AuthProbeResult;
}

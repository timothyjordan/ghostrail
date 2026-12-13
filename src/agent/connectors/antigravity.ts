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
import { NO_OUTPUT_REASON } from "../failure.js";

const MAX_REASON = 500;

function truncate(text: string): string {
  return text.length <= MAX_REASON ? text : `${text.slice(0, MAX_REASON)}…`;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validCost(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

interface AntigravityEnvelope {
  status?: string;
  response?: string;
  error?: string;
  costUsd?: number;
}

function parseEnvelope(stdout: string): AntigravityEnvelope | undefined {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const status = asNonEmptyString(record.status);
  const response = asNonEmptyString(record.response);
  let error = asNonEmptyString(record.error);
  if (error === undefined && typeof record.error === "object" && record.error !== null) {
    error = asNonEmptyString((record.error as Record<string, unknown>).message);
  }
  const costUsd = validCost(record.total_cost_usd) ?? validCost(record.cost_usd);
  return {
    ...(status === undefined ? {} : { status }),
    ...(response === undefined ? {} : { response }),
    ...(error === undefined ? {} : { error }),
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

const CAPABILITIES: AgentCapabilities = {
  selfSandboxed: true,
  supportsBudgetUsd: false,
  supportsAllowedTools: false,
  supportsDisallowedTools: false,
  supportsModel: true,
  defaultBinary: "agy",
  authEnvVars: ["GEMINI_API_KEY", "AGY_ADC_AUTH"],
};

export const antigravityConnector: AgentConnector = {
  kind: "antigravity",
  capabilities: CAPABILITIES,

  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation {
    const binary = options.agent.binary ?? CAPABILITIES.defaultBinary;
    const command = [
      binary,
      "-p",
      options.prompt,
      "--output-format",
      "json",
      "--sandbox",
      "--dangerously-skip-permissions",
    ];
    if (options.agent.model !== undefined) {
      command.push("--model", options.agent.model);
    }
    if (Number.isFinite(options.guardrails.timeoutMs) && options.guardrails.timeoutMs > 0) {
      const seconds = Math.max(1, Math.ceil(options.guardrails.timeoutMs / 1000));
      command.push("--print-timeout", `${seconds}s`);
    }
    if (options.agent.extraArgs !== undefined && options.agent.extraArgs.length > 0) {
      command.push(...options.agent.extraArgs);
    }
    return { command };
  },

  parseOutput(result: ExecResult): ConnectorOutput {
    const envelope = parseEnvelope(result.stdout);
    const spokenReason = envelope?.response === undefined ? undefined : truncate(envelope.response);
    let failureSummary: string | undefined;
    if (result.exitCode !== 0) {
      const reason =
        envelope?.error ??
        asNonEmptyString(result.stderr) ??
        envelope?.response ??
        asNonEmptyString(result.stdout) ??
        NO_OUTPUT_REASON;
      failureSummary = `agy exited ${result.exitCode}: ${truncate(reason)}`;
    }
    return {
      ...(envelope?.costUsd === undefined ? {} : { costUsd: envelope.costUsd }),
      ...(spokenReason === undefined ? {} : { spokenReason }),
      ...(failureSummary === undefined ? {} : { failureSummary }),
    };
  },

  buildProbeInvocation(agent: AgentConfig): AgentInvocation {
    const binary = agent.binary ?? CAPABILITIES.defaultBinary;
    const command = [binary, "-p", "ok", "--output-format", "json", "--sandbox"];
    if (agent.model !== undefined) {
      command.push("--model", agent.model);
    }
    return { command };
  },

  classifyProbeResult(result: ExecResult): AuthProbeResult {
    const envelope = parseEnvelope(result.stdout);
    if (result.exitCode === 0 && (envelope === undefined || envelope.status === "SUCCESS")) {
      return { status: "pass", detail: "agy headless probe answered" };
    }
    const text = `${envelope?.error ?? ""}\n${result.stdout}\n${result.stderr}`;
    if (result.exitCode === 127 || /ENOENT|command not found/i.test(text)) {
      return {
        status: "fail",
        detail: "agy CLI binary not found on PATH",
        fix: "install Antigravity CLI (`agy`) or set [agent].binary in ghostrail.toml",
      };
    }
    if (/401|403|unauthenticated|unauthorized|api[_ ]key|credential|not logged in/i.test(text)) {
      return {
        status: "fail",
        detail: "agy authentication failed",
        fix: 'sign in with `agy`, or set GEMINI_API_KEY (with "modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json) or AGY_ADC_AUTH=true',
      };
    }
    const detail =
      envelope?.error !== undefined
        ? `agy probe failed (${envelope.status ?? "ERROR"}): ${truncate(envelope.error)}`
        : (this.parseOutput(result).failureSummary ??
          `agy probe failed with status ${envelope?.status ?? String(result.exitCode)}`);
    return { status: "fail", detail };
  },
};

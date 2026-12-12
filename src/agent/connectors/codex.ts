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
const PROBE_PROMPT = "Reply with exactly the single word: ok";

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

function extractMessageText(item: Record<string, unknown>): string | undefined {
  const direct = asNonEmptyString(item.text);
  if (direct !== undefined) return direct;
  const content = item.content;
  if (typeof content === "string") return asNonEmptyString(content);
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "object" && part !== null) {
        const text = asNonEmptyString((part as Record<string, unknown>).text);
        if (text !== undefined) parts.push(text);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  return undefined;
}

interface ParsedCodexStream {
  spokenReason?: string;
  costUsd?: number;
  errorMessage?: string;
}

function parseCodexJsonl(stdout: string): ParsedCodexStream {
  let spokenReason: string | undefined;
  let costUsd: number | undefined;
  let errorMessage: string | undefined;

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event !== "object" || event === null || Array.isArray(event)) continue;
    const record = event as Record<string, unknown>;
    const type = record.type;

    if (type === "item.completed" && typeof record.item === "object" && record.item !== null) {
      const item = record.item as Record<string, unknown>;
      if (item.type === "agent_message") {
        const text = extractMessageText(item);
        if (text !== undefined) spokenReason = text;
      }
    } else if (type === "turn.completed") {
      const cost = validCost(record.total_cost_usd) ?? validCost(record.cost_usd);
      if (cost !== undefined) costUsd = cost;
    } else if (type === "turn.failed") {
      const errObj =
        typeof record.error === "object" && record.error !== null
          ? (record.error as Record<string, unknown>)
          : undefined;
      const msg =
        asNonEmptyString(errObj?.message) ??
        asNonEmptyString(record.error) ??
        asNonEmptyString(record.message);
      if (msg !== undefined) errorMessage = msg;
    } else if (type === "error") {
      const msg = asNonEmptyString(record.message) ?? asNonEmptyString(record.error);
      if (msg !== undefined) errorMessage = msg;
    }
  }

  return {
    ...(spokenReason === undefined ? {} : { spokenReason: truncate(spokenReason) }),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}

const CAPABILITIES: AgentCapabilities = {
  selfSandboxed: true,
  supportsBudgetUsd: false,
  supportsAllowedTools: false,
  supportsDisallowedTools: false,
  supportsModel: true,
  defaultBinary: "codex",
  authEnvVars: ["OPENAI_API_KEY"],
};

export const codexConnector: AgentConnector = {
  kind: "codex",
  capabilities: CAPABILITIES,

  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation {
    const binary = options.agent.binary ?? CAPABILITIES.defaultBinary;
    // `--trust` ensures project AGENTS.md loads in a fresh worktree; `--ephemeral`
    // avoids polluting interactive session history. `--full-auto` is deprecated
    // and must never be passed.
    const command = [
      binary,
      "exec",
      "-",
      "--json",
      "--sandbox",
      "workspace-write",
      "--trust",
      "--ephemeral",
    ];
    if (options.agent.model !== undefined) {
      command.push("--model", options.agent.model);
    }
    if (options.agent.extraArgs !== undefined && options.agent.extraArgs.length > 0) {
      command.push(...options.agent.extraArgs);
    }
    return {
      command,
      stdin: options.prompt,
    };
  },

  parseOutput(result: ExecResult): ConnectorOutput {
    const parsed = parseCodexJsonl(result.stdout);
    let failureSummary: string | undefined;
    if (result.exitCode !== 0) {
      const reason =
        parsed.errorMessage ??
        asNonEmptyString(result.stderr) ??
        parsed.spokenReason ??
        asNonEmptyString(result.stdout) ??
        NO_OUTPUT_REASON;
      failureSummary = `codex exited ${result.exitCode}: ${truncate(reason)}`;
    }
    return {
      ...(parsed.costUsd === undefined ? {} : { costUsd: parsed.costUsd }),
      ...(parsed.spokenReason === undefined ? {} : { spokenReason: parsed.spokenReason }),
      ...(failureSummary === undefined ? {} : { failureSummary }),
    };
  },

  buildProbeInvocation(agent: AgentConfig): AgentInvocation {
    const binary = agent.binary ?? CAPABILITIES.defaultBinary;
    const command = [binary, "exec", "-", "--json", "--sandbox", "read-only", "--ephemeral"];
    if (agent.model !== undefined) {
      command.push("--model", agent.model);
    }
    return {
      command,
      stdin: PROBE_PROMPT,
    };
  },

  classifyProbeResult(result: ExecResult): AuthProbeResult {
    if (result.exitCode === 0) {
      return { status: "pass", detail: "codex exec answered" };
    }
    const text = `${result.stdout}\n${result.stderr}`;
    if (result.exitCode === 127 || /ENOENT|command not found/i.test(text)) {
      return {
        status: "fail",
        detail: "codex CLI binary not found on PATH",
        fix: "install Codex CLI or set [agent].binary in ghostrail.toml",
      };
    }
    if (/401|invalid[_ ]api[_ ]key|unauthorized|not logged in|authentication/i.test(text)) {
      return {
        status: "fail",
        detail: "codex authentication failed (401 / invalid API key or missing login)",
        fix: "set a valid OPENAI_API_KEY or run `codex login`",
      };
    }
    const parsed = this.parseOutput(result);
    return {
      status: "fail",
      detail: parsed.failureSummary ?? `codex exited ${result.exitCode}: ${NO_OUTPUT_REASON}`,
    };
  },
};

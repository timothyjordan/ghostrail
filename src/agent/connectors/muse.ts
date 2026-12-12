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

function extractText(record: Record<string, unknown>): string | undefined {
  const direct =
    asNonEmptyString(record.response) ??
    asNonEmptyString(record.result) ??
    asNonEmptyString(record.text);
  if (direct !== undefined) return direct;
  const content = record.content;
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

interface ParsedMuseStream {
  spokenReason?: string;
  costUsd?: number;
  errorMessage?: string;
}

function parseMuseJsonl(stdout: string): ParsedMuseStream {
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

    const cost = validCost(record.total_cost_usd) ?? validCost(record.cost_usd);
    if (cost !== undefined) costUsd = cost;

    if (type === "error") {
      const errObj =
        typeof record.error === "object" && record.error !== null
          ? (record.error as Record<string, unknown>)
          : undefined;
      const msg =
        asNonEmptyString(errObj?.message) ??
        asNonEmptyString(record.message) ??
        asNonEmptyString(record.error);
      if (msg !== undefined) errorMessage = msg;
      continue;
    }

    if (
      type === "assistant_message" ||
      type === "result" ||
      type === "final" ||
      record.role === "assistant"
    ) {
      const text = extractText(record);
      if (text !== undefined) spokenReason = text;
      continue;
    }

    if (typeof record.message === "object" && record.message !== null) {
      const msg = record.message as Record<string, unknown>;
      if (msg.role === "assistant") {
        const text = extractText(msg);
        if (text !== undefined) spokenReason = text;
      }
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
  defaultBinary: "muse",
  authEnvVars: ["MUSE_API_KEY"],
};

export const museConnector: AgentConnector = {
  kind: "muse",
  capabilities: CAPABILITIES,

  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation {
    const binary = options.agent.binary ?? CAPABILITIES.defaultBinary;
    // `--trust-workspace` loads project AGENTS.md in a fresh worktree;
    // `--prompt-file` reads the staged `.ghostrail/prompt.md`; `--yolo` enables
    // unattended execution without interactive approval prompts.
    const command = [
      binary,
      "exec",
      "--json",
      "--prompt-file",
      options.promptFilePath,
      "--trust-workspace",
      "--no-session-log",
      "--yolo",
    ];
    if (options.agent.model !== undefined) {
      command.push("--model", options.agent.model);
    }
    if (options.agent.extraArgs !== undefined && options.agent.extraArgs.length > 0) {
      command.push(...options.agent.extraArgs);
    }
    return { command };
  },

  parseOutput(result: ExecResult): ConnectorOutput {
    const parsed = parseMuseJsonl(result.stdout);
    let failureSummary: string | undefined;
    if (result.exitCode !== 0) {
      const reason =
        parsed.errorMessage ??
        asNonEmptyString(result.stderr) ??
        parsed.spokenReason ??
        asNonEmptyString(result.stdout) ??
        NO_OUTPUT_REASON;
      failureSummary = `muse exited ${result.exitCode}: ${truncate(reason)}`;
    }
    return {
      ...(parsed.costUsd === undefined ? {} : { costUsd: parsed.costUsd }),
      ...(parsed.spokenReason === undefined ? {} : { spokenReason: parsed.spokenReason }),
      ...(failureSummary === undefined ? {} : { failureSummary }),
    };
  },

  buildProbeInvocation(agent: AgentConfig): AgentInvocation {
    const binary = agent.binary ?? CAPABILITIES.defaultBinary;
    const command = [binary, "exec", "--json", "--no-session-log", PROBE_PROMPT];
    if (agent.model !== undefined) {
      command.push("--model", agent.model);
    }
    return { command };
  },

  classifyProbeResult(result: ExecResult): AuthProbeResult {
    if (result.exitCode === 0) {
      return { status: "pass", detail: "muse exec answered" };
    }
    const text = `${result.stdout}\n${result.stderr}`;
    if (result.exitCode === 127 || /ENOENT|command not found/i.test(text)) {
      return {
        status: "fail",
        detail: "muse CLI binary not found on PATH",
        fix: "install Muse Code CLI (`muse`) or set [agent].binary in ghostrail.toml",
      };
    }
    if (/401|403|unauthorized|invalid[_ ]api[_ ]key|not logged in|authentication/i.test(text)) {
      return {
        status: "fail",
        detail: "muse authentication failed",
        fix: "set a valid MUSE_API_KEY or sign in with `muse`",
      };
    }
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(text)) {
      return {
        status: "warn",
        detail: "muse probe encountered a network error",
        fix: "verify network connectivity and retry `ghostrail doctor`",
      };
    }
    const parsed = this.parseOutput(result);
    return {
      status: "fail",
      detail: parsed.failureSummary ?? `muse exited ${result.exitCode}: ${NO_OUTPUT_REASON}`,
    };
  },
};

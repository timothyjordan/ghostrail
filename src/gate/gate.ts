import type { ExecOptions } from "../backend/types.js";
import type { Gate, GateContext, GateResult, GateStepResult } from "../loop/ports.js";
import { redactSecrets } from "../secrets/redact.js";

/**
 * Default per-stream character cap for captured failing-step output. Keeps run
 * rows small enough for fast board listings while preserving both the header
 * and the failing tail of typical lint, typecheck, and test output.
 */
export const DEFAULT_MAX_GATE_OUTPUT = 4_000;

export interface CommandGateOptions {
  /** Per-stream character cap for failing-step output. Defaults to {@link DEFAULT_MAX_GATE_OUTPUT}. */
  maxOutputChars?: number;
  /** Secret values to redact from captured failing-step output. */
  secrets?: readonly string[];
  /** Operator-approved host env var names (`[backend].forward_env`) to forward to gate commands. */
  forwardEnv?: readonly string[];
}

/**
 * Bound command output to at most `maxChars` characters using a head-and-tail
 * slice with an explicit elision marker in the middle. Many tools print a
 * summary at the top and the failure details at the bottom, so keeping both
 * ends preserves more signal than truncating from either side alone.
 */
export function truncateGateOutput(text: string, maxChars = DEFAULT_MAX_GATE_OUTPUT): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;

  const placeholder = `\n... [${text.length} chars omitted] ...\n`;
  if (maxChars <= placeholder.length) {
    return text.slice(0, maxChars);
  }

  const budget = maxChars - placeholder.length;
  const headLen = Math.floor(budget * 0.4);
  const tailLen = budget - headLen;
  const omitted = text.length - headLen - tailLen;
  const marker = `\n... [${omitted} chars omitted] ...\n`;

  return `${text.slice(0, headLen)}${marker}${text.slice(text.length - tailLen)}`;
}

/**
 * Format captured stdout/stderr from a failed gate step into a readable block,
 * or undefined when neither stream has content.
 */
export function formatGateStepOutput(
  step: Pick<GateStepResult, "stdout" | "stderr">,
): string | undefined {
  const sections: string[] = [];
  if (step.stdout !== undefined && step.stdout.trim().length > 0) {
    sections.push(`stdout:\n${step.stdout}`);
  }
  if (step.stderr !== undefined && step.stderr.trim().length > 0) {
    sections.push(`stderr:\n${step.stderr}`);
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

/** Redact and bound one output stream, returning undefined when empty/blank. */
function captureStream(
  raw: string,
  secrets: readonly string[],
  maxChars: number,
): string | undefined {
  if (raw.trim().length === 0) return undefined;
  const redacted = secrets.length > 0 ? redactSecrets(raw, secrets) : raw;
  const bounded = truncateGateOutput(redacted, maxChars);
  return bounded.trim().length === 0 ? undefined : bounded;
}

/**
 * The oracle: runs the configured gate commands in order inside the workspace,
 * through the backend, so it behaves identically on every backend. Each command
 * is run via `sh -c`, capturing its exit code and duration. It fails fast: the
 * first non-zero command stops the run and the gate does not pass. On a failing
 * step, bounded, secret-redacted stdout and stderr are attached so trackers,
 * the board, and retries can see why the step failed. Passing steps omit output
 * to keep run rows compact. An empty command list passes vacuously.
 */
export class CommandGate implements Gate {
  private readonly maxOutputChars: number;
  private readonly secrets: readonly string[];
  private readonly forwardEnv: readonly string[];

  constructor(options: CommandGateOptions = {}) {
    this.maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_GATE_OUTPUT;
    this.secrets = options.secrets ?? [];
    this.forwardEnv = options.forwardEnv ?? [];
  }

  async run(context: GateContext): Promise<GateResult> {
    const steps: GateStepResult[] = [];
    const execOptions: ExecOptions = {
      forwardEnv: this.forwardEnv.length > 0 ? this.forwardEnv : false,
      ...(context.timeoutMs === undefined ? {} : { timeoutMs: context.timeoutMs }),
    };
    const secrets =
      context.secrets === undefined || context.secrets.length === 0
        ? this.secrets
        : [...this.secrets, ...context.secrets];

    for (const command of context.commands) {
      const result = await context.backend.exec(
        context.workspace,
        ["sh", "-c", command],
        execOptions,
      );
      if (result.exitCode !== 0) {
        const stdout = captureStream(result.stdout, secrets, this.maxOutputChars);
        const stderr = captureStream(result.stderr, secrets, this.maxOutputChars);
        steps.push({
          name: command,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          ...(stdout === undefined ? {} : { stdout }),
          ...(stderr === undefined ? {} : { stderr }),
        });
        return { passed: false, steps };
      }
      steps.push({ name: command, exitCode: result.exitCode, durationMs: result.durationMs });
    }

    return { passed: true, steps };
  }
}

import type { Gate, GateContext, GateResult, GateStepResult } from "../loop/ports.js";

/**
 * The oracle: runs the configured gate commands in order inside the workspace,
 * through the backend, so it behaves identically on every backend. Each command
 * is run via `sh -c`, capturing its exit code and duration. It fails fast: the
 * first non-zero command stops the run and the gate does not pass. An empty
 * command list passes vacuously.
 */
export class CommandGate implements Gate {
  async run(context: GateContext): Promise<GateResult> {
    const steps: GateStepResult[] = [];
    const execOptions = context.timeoutMs === undefined ? {} : { timeoutMs: context.timeoutMs };

    for (const command of context.commands) {
      const result = await context.backend.exec(
        context.workspace,
        ["sh", "-c", command],
        execOptions,
      );
      steps.push({ name: command, exitCode: result.exitCode, durationMs: result.durationMs });
      if (result.exitCode !== 0) {
        return { passed: false, steps };
      }
    }

    return { passed: true, steps };
  }
}

import type { Agent, AgentContext, AgentOutcome } from "../loop/ports.js";
import {
  type ClaudeArgsOptions,
  buildClaudeArgs,
  claudeCodeConnector,
} from "./connectors/claude-code.js";
import { HeadlessAgentRunner, RESULT_PATH } from "./runner.js";

export { buildClaudeArgs, RESULT_PATH, type ClaudeArgsOptions };

/**
 * The claude-code headless agent adapter.
 *
 * Thin wrapper over {@link HeadlessAgentRunner} and {@link claudeCodeConnector}
 * kept exported for backwards compatibility with existing callers and tests.
 */
export class ClaudeCodeAgent implements Agent {
  private readonly runner: HeadlessAgentRunner;

  constructor(profileDir?: string, promptSourceDir?: string) {
    this.runner = new HeadlessAgentRunner(claudeCodeConnector, {
      ...(profileDir === undefined ? {} : { profileDir }),
      ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    });
  }

  run(context: AgentContext): Promise<AgentOutcome> {
    return this.runner.run(context);
  }
}

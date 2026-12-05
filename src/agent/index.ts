export {
  buildClaudeArgs,
  type ClaudeArgsOptions,
  ClaudeCodeAgent,
  RESULT_PATH,
} from "./claude-code.js";
export type {
  AgentCapabilities,
  AgentConnector,
  AgentInvocation,
  AuthProbeResult,
  ConnectorInvocationOptions,
  ConnectorOutput,
} from "./connector.js";
export { antigravityConnector } from "./connectors/antigravity.js";
export { claudeCodeConnector } from "./connectors/claude-code.js";
export { codexConnector } from "./connectors/codex.js";
export { museConnector } from "./connectors/muse.js";
export {
  buildUnattendedPreamble,
  type PassKind,
  type PreambleOptions,
} from "./preamble.js";
export { NO_DESCRIPTION, renderPrompt } from "./prompt.js";
export { createAgent, getAgentConnector, listAgentConnectors } from "./registry.js";
export { parseAgentResult } from "./result.js";
export { type CreateAgentOptions, HeadlessAgentRunner, PROMPT_PATH } from "./runner.js";

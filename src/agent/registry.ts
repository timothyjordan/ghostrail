import { AGENT_KINDS, type AgentConfig, type AgentKind } from "../config/schema.js";
import type { Agent } from "../loop/ports.js";
import type { AgentConnector } from "./connector.js";
import { antigravityConnector } from "./connectors/antigravity.js";
import { claudeCodeConnector } from "./connectors/claude-code.js";
import { codexConnector } from "./connectors/codex.js";
import { museConnector } from "./connectors/muse.js";
import { type CreateAgentOptions, HeadlessAgentRunner } from "./runner.js";

const CONNECTORS: readonly AgentConnector[] = [
  claudeCodeConnector,
  antigravityConnector,
  museConnector,
  codexConnector,
];

const CONNECTOR_BY_KIND = new Map<AgentKind, AgentConnector>(
  CONNECTORS.map((connector) => [connector.kind, connector]),
);

/** Look up a registered headless coding agent connector by kind. */
export function getAgentConnector(kind: string): AgentConnector | undefined {
  return CONNECTOR_BY_KIND.get(kind as AgentKind);
}

/** Return all registered headless coding agent connectors in canonical order. */
export function listAgentConnectors(): readonly AgentConnector[] {
  return CONNECTORS;
}

/** Construct an {@link Agent} backed by the connector named in `config.kind`. */
export function createAgent(config: AgentConfig, options?: CreateAgentOptions): Agent {
  const connector = getAgentConnector(config.kind);
  if (connector === undefined) {
    throw new Error(
      `unknown agent kind "${config.kind}": expected one of ${AGENT_KINDS.join(", ")}`,
    );
  }
  return new HeadlessAgentRunner(connector, options);
}

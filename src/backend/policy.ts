import type { AgentConnector } from "../agent/connector.js";
import type { BackendConfig, BackendKind } from "../config/schema.js";

export interface IsolationAdvisory {
  level: "ok" | "warn";
  detail: string;
  fix?: string;
}

/**
 * Return the default isolation backend for a given agent connector.
 *
 * Self-sandboxed coding agents default to `local-worktree` so each run gets a
 * clean git worktree without wrapping the agent in a redundant container.
 */
export function resolveDefaultBackendKind(connector: AgentConnector): BackendKind {
  return connector.capabilities.selfSandboxed ? "local-worktree" : "container";
}

/**
 * Evaluate whether the configured backend matches the agent's sandboxing model.
 *
 * Explicit `container` opt-ins are honored, but wrapping a self-sandboxed agent
 * in a Docker container triggers an advisory warning.
 */
export function checkIsolationPolicy(
  backend: BackendConfig,
  connector: AgentConnector,
): IsolationAdvisory {
  if (backend.kind === "container" && connector.capabilities.selfSandboxed) {
    return {
      level: "warn",
      detail: `${connector.kind} already provides its own sandbox; wrapping it in a Docker container adds overhead and may break host CLI auth`,
      fix: 'set [backend] kind = "local-worktree"',
    };
  }
  return {
    level: "ok",
    detail: `${backend.kind} isolation matches ${connector.kind}`,
  };
}

import { describe, expect, it } from "vitest";
import type { AgentConnector } from "../../src/agent/connector.js";
import { listAgentConnectors } from "../../src/agent/registry.js";
import { checkIsolationPolicy, resolveDefaultBackendKind } from "../../src/backend/policy.js";

function nonSandboxedConnector(): AgentConnector {
  const base = listAgentConnectors()[0];
  if (!base) throw new Error("expected at least one registered connector");
  return {
    ...base,
    capabilities: { ...base.capabilities, selfSandboxed: false },
  };
}

describe("worktree-first isolation policy", () => {
  it("defaults every selfSandboxed connector to local-worktree", () => {
    for (const connector of listAgentConnectors()) {
      expect(connector.capabilities.selfSandboxed).toBe(true);
      expect(resolveDefaultBackendKind(connector)).toBe("local-worktree");
    }
  });

  it("defaults non-selfSandboxed connectors to container", () => {
    expect(resolveDefaultBackendKind(nonSandboxedConnector())).toBe("container");
  });

  it("returns ok when a selfSandboxed connector uses local-worktree", () => {
    for (const connector of listAgentConnectors()) {
      const advisory = checkIsolationPolicy(
        { kind: "local-worktree", managedCheckout: true },
        connector,
      );
      expect(advisory.level).toBe("ok");
      expect(advisory.fix).toBeUndefined();
    }
  });

  it("returns ok when a selfSandboxed connector uses container (never warns to switch to local-worktree)", () => {
    for (const connector of listAgentConnectors()) {
      const advisory = checkIsolationPolicy(
        { kind: "container", managedCheckout: true, image: "ghostrail:local" },
        connector,
      );
      expect(advisory.level).toBe("ok");
      expect(advisory.fix).toBeUndefined();
    }
  });

  it("returns ok when a non-selfSandboxed connector uses container", () => {
    const advisory = checkIsolationPolicy(
      { kind: "container", managedCheckout: true },
      nonSandboxedConnector(),
    );
    expect(advisory.level).toBe("ok");
  });
});

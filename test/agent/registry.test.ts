import { describe, expect, it } from "vitest";
import {
  HeadlessAgentRunner,
  createAgent,
  getAgentConnector,
  listAgentConnectors,
} from "../../src/agent/index.js";
import { AGENT_KINDS, type AgentConfig } from "../../src/config/schema.js";

describe("agent connector registry", () => {
  it("registers all four MVP connectors in canonical order", () => {
    const connectors = listAgentConnectors();
    expect(connectors.map((c) => c.kind)).toEqual([...AGENT_KINDS]);
  });

  it.each(AGENT_KINDS)("resolves connector and creates HeadlessAgentRunner for %s", (kind) => {
    const connector = getAgentConnector(kind);
    expect(connector).toBeDefined();
    expect(connector?.kind).toBe(kind);
    expect(connector?.capabilities.selfSandboxed).toBe(true);

    const agent = createAgent({
      kind,
      prompt: "prompts/resolve-issue.md",
      allowedTools: ["Read"],
    });
    expect(agent).toBeInstanceOf(HeadlessAgentRunner);
    expect((agent as HeadlessAgentRunner).connector.kind).toBe(kind);
  });

  it("returns undefined for unknown kind and throws a clear error in createAgent", () => {
    expect(getAgentConnector("nonexistent")).toBeUndefined();
    expect(() =>
      createAgent({
        kind: "nonexistent" as AgentConfig["kind"],
        prompt: "p.md",
        allowedTools: [],
      }),
    ).toThrow("expected one of claude-code, antigravity, muse, codex");
  });
});

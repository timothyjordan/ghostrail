import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/load.js";
import { AGENT_KINDS } from "../../src/config/schema.js";

function tomlWithAgent(agentBlock: string, extra = ""): string {
  return `
[factory]
name = "demo"

[source]
kind = "linear"
team = "TJ"

[agent]
${agentBlock}
${extra}
`;
}

describe("[agent] config schema and validation", () => {
  it.each(AGENT_KINDS)("accepts supported agent.kind %s", (kind) => {
    const parsed = parseConfig(
      tomlWithAgent(`kind = "${kind}"\nprompt = "prompts/resolve-issue.md"`),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.agent.kind).toBe(kind);
  });

  it("rejects unknown agent.kind with a clear error listing all supported connectors", () => {
    const parsed = parseConfig(
      tomlWithAgent('kind = "unknown-agent"\nprompt = "prompts/resolve-issue.md"'),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors).toContainEqual({
      path: "agent.kind",
      message: "expected one of claude-code, antigravity, muse, codex",
    });
  });

  it("parses optional model, binary, and extra_args fields", () => {
    const parsed = parseConfig(
      tomlWithAgent(`
kind = "codex"
prompt = "prompts/resolve-issue.md"
model = "o3"
binary = "/usr/local/bin/codex"
extra_args = ["--effort", "high"]
`),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.agent.model).toBe("o3");
    expect(parsed.value.agent.binary).toBe("/usr/local/bin/codex");
    expect(parsed.value.agent.extraArgs).toEqual(["--effort", "high"]);
  });

  it("accepts an empty extra_args array", () => {
    const parsed = parseConfig(tomlWithAgent('kind = "muse"\nprompt = "p.md"\nextra_args = []'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.agent.extraArgs).toEqual([]);
  });

  it("rejects empty binary and binary containing NUL bytes", () => {
    const empty = parseConfig(tomlWithAgent('kind = "codex"\nprompt = "p.md"\nbinary = ""'));
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors.some((e) => e.path === "agent.binary")).toBe(true);
    }

    const nul = parseConfig(
      tomlWithAgent('kind = "codex"\nprompt = "p.md"\nbinary = "/bin/codex\\u0000x"'),
    );
    expect(nul.ok).toBe(false);
    if (!nul.ok) {
      expect(nul.errors).toContainEqual({
        path: "agent.binary",
        message: "must not contain NUL bytes",
      });
    }
  });

  it("rejects non-string entries or non-array values for extra_args", () => {
    const notArray = parseConfig(
      tomlWithAgent('kind = "codex"\nprompt = "p.md"\nextra_args = "--foo"'),
    );
    expect(notArray.ok).toBe(false);
    if (!notArray.ok) {
      expect(notArray.errors.some((e) => e.path === "agent.extra_args")).toBe(true);
    }

    const badElem = parseConfig(
      tomlWithAgent('kind = "codex"\nprompt = "p.md"\nextra_args = ["--foo", 42]'),
    );
    expect(badElem.ok).toBe(false);
    if (!badElem.ok) {
      expect(badElem.errors.some((e) => e.path === "agent.extra_args")).toBe(true);
    }
  });

  it("defaults omitted [backend] to local-worktree with managedCheckout true", () => {
    const parsed = parseConfig(tomlWithAgent('kind = "antigravity"\nprompt = "p.md"'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.backend).toEqual({
      kind: "local-worktree",
      managedCheckout: true,
    });
  });
});

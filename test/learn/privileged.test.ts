import { describe, expect, it } from "vitest";
import {
  PRIVILEGED_CONFIG_SECTIONS,
  detectPrivilegedChanges,
  formatPrivilegedWarningBanner,
} from "../../src/learn/privileged.js";

const BASE_CONFIG = `
[factory]
name = "demo"
base_branch = "main"

[agent]
kind = "claude-code"
prompt = "prompts/resolve.md"

[gate]
commands = ["pnpm lint", "pnpm test:unit"]

[guardrails]
max_items_per_run = 3
budget_usd_per_item = 3

[backend]
kind = "container"

[output]
open_pr = true
auto_merge = false
`;

describe("detectPrivilegedChanges and formatPrivilegedWarningBanner", () => {
  it("exports the expected privileged config sections", () => {
    expect(PRIVILEGED_CONFIG_SECTIONS).toEqual(["gate", "guardrails", "backend", "output"]);
  });

  it("returns empty list when only prompts or rules files change", async () => {
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["reference/research-rules.md", "prompts/resolve.md"],
      readBaseFile: async () => "old",
      readStagedFile: async () => "new",
    });
    expect(flagged).toEqual([]);
    expect(formatPrivilegedWarningBanner(flagged)).toBe("");
  });

  it("returns empty list when ghostrail.toml changes only non-privileged sections", async () => {
    const updated = BASE_CONFIG.replace(
      'prompt = "prompts/resolve.md"',
      'prompt = "prompts/v2.md"',
    );
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["ghostrail.toml"],
      readBaseFile: async () => BASE_CONFIG,
      readStagedFile: async () => updated,
    });
    expect(flagged).toEqual([]);
  });

  it("flags edits to [gate], [guardrails], [backend], or [output] in ghostrail.toml", async () => {
    const updated = BASE_CONFIG.replace(
      'commands = ["pnpm lint", "pnpm test:unit"]',
      "commands = []",
    ).replace("auto_merge = false", "auto_merge = true");
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["ghostrail.toml"],
      readBaseFile: async () => BASE_CONFIG,
      readStagedFile: async () => updated,
    });
    expect(flagged).toEqual(["ghostrail.toml ([gate])", "ghostrail.toml ([output])"]);

    const banner = formatPrivilegedWarningBanner(flagged);
    expect(banner).toContain("> [!WARNING]");
    expect(banner).toContain("ghostrail.toml ([gate])");
    expect(banner).toContain("ghostrail.toml ([output])");
  });

  it("fails closed and flags unparseable staged ghostrail.toml (Review Focus #4)", async () => {
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["sub/ghostrail.toml"],
      readBaseFile: async () => BASE_CONFIG,
      readStagedFile: async () => "[gate\nbroken toml ====",
    });
    expect(flagged).toEqual(["sub/ghostrail.toml (unparseable config)"]);
  });

  it("flags changes to CI workflow files under .github/workflows/", async () => {
    const flagged = await detectPrivilegedChanges({
      changedPaths: [".github/workflows/ci.yml", "prompts/resolve.md"],
      readBaseFile: async () => "name: ci",
      readStagedFile: async () => "name: ci modified",
    });
    expect(flagged).toEqual([".github/workflows/ci.yml (CI workflow)"]);
  });

  it("flags [learn] confinement and gating keys while leaving benign [learn] tuning keys unflagged", async () => {
    const baseWithLearn = `${BASE_CONFIG}
[learn]
prompt = "prompts/learn.md"
targets = ["prompts/**", "ghostrail.toml"]
include_paths = ["reports/**"]
run_gate = true
every = "30m"
`;
    // Benign tuning edit stays unflagged
    const benign = baseWithLearn.replace('every = "30m"', 'every = "1h"');
    expect(
      await detectPrivilegedChanges({
        changedPaths: ["ghostrail.toml"],
        readBaseFile: async () => baseWithLearn,
        readStagedFile: async () => benign,
      }),
    ).toEqual([]);

    // Widening targets and disabling run_gate are flagged
    const escalated = baseWithLearn
      .replace('targets = ["prompts/**", "ghostrail.toml"]', 'targets = ["**"]')
      .replace("run_gate = true", "run_gate = false");
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["ghostrail.toml"],
      readBaseFile: async () => baseWithLearn,
      readStagedFile: async () => escalated,
    });
    expect(flagged).toEqual([
      "ghostrail.toml ([learn].targets)",
      "ghostrail.toml ([learn].run_gate)",
    ]);
  });

  it("flags [agent] execution and tool-permission keys while leaving [agent].prompt unflagged", async () => {
    const baseWithTools = `${BASE_CONFIG.replace(
      'prompt = "prompts/resolve.md"',
      'prompt = "prompts/resolve.md"\nallowed_tools = ["Read", "Edit"]\ndisallowed_tools = ["Bash"]',
    )}`;
    const widened = baseWithTools
      .replace('allowed_tools = ["Read", "Edit"]', 'allowed_tools = ["Read", "Edit", "Bash"]')
      .replace('disallowed_tools = ["Bash"]', "disallowed_tools = []");
    const flagged = await detectPrivilegedChanges({
      changedPaths: ["ghostrail.toml"],
      readBaseFile: async () => baseWithTools,
      readStagedFile: async () => widened,
    });
    expect(flagged).toEqual([
      "ghostrail.toml ([agent].allowed_tools)",
      "ghostrail.toml ([agent].disallowed_tools)",
    ]);
  });
});

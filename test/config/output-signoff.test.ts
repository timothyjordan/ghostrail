import { describe, expect, it } from "vitest";
import {
  formatEffectiveConfig,
  parseConfig,
  resolveEffectiveConfig,
} from "../../src/config/index.js";

const BASE = `
[factory]
name = "demo"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

describe("[output].signoff config parsing and effective config display", () => {
  it("defaults output.signoff to false when [output] is omitted", () => {
    const parsed = parseConfig(BASE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.output.signoff).toBe(false);
  });

  it("defaults output.signoff to false when [output] is present without signoff", () => {
    const parsed = parseConfig(`${BASE}\n[output]\ndraft = true\n`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.output.signoff).toBe(false);
  });

  it("parses signoff = true and signoff = false", () => {
    const enabled = parseConfig(`${BASE}\n[output]\nsignoff = true\n`);
    expect(enabled.ok).toBe(true);
    if (!enabled.ok) return;
    expect(enabled.value.output.signoff).toBe(true);

    const disabled = parseConfig(`${BASE}\n[output]\nsignoff = false\n`);
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;
    expect(disabled.value.output.signoff).toBe(false);
  });

  it("rejects non-boolean values for [output].signoff", () => {
    for (const raw of ['"yes"', "1"]) {
      const parsed = parseConfig(`${BASE}\n[output]\nsignoff = ${raw}\n`);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) return;
      expect(parsed.errors.some((e) => e.path === "output.signoff")).toBe(true);
    }
  });

  it("preserves repo-committed [output].signoff = true, allows deployment override, and renders it in formatEffectiveConfig", () => {
    const repoOnly = resolveEffectiveConfig({
      repoToml: `${BASE}\n[output]\nsignoff = true\n`,
      repoPath: "/repo/ghostrail.toml",
      repoRoot: "/repo",
    });
    expect(repoOnly.ok).toBe(true);
    if (!repoOnly.ok) return;
    expect(repoOnly.value.config.output.signoff).toBe(true);
    expect(repoOnly.value.warnings ?? []).toEqual([]);
    expect(repoOnly.value.sources["output.signoff"]).toBe("repo");
    expect(formatEffectiveConfig(repoOnly.value)).toContain("output.signoff = true  # repo");

    const overridden = resolveEffectiveConfig({
      repoToml: `${BASE}\n[output]\nsignoff = true\n`,
      repoPath: "/repo/ghostrail.toml",
      repoRoot: "/repo",
      deploymentToml: "[output]\nsignoff = false\n",
      deploymentPath: "/home/u/.config/ghostrail/repos/demo/config.toml",
    });
    expect(overridden.ok).toBe(true);
    if (!overridden.ok) return;
    expect(overridden.value.config.output.signoff).toBe(false);
    expect(overridden.value.sources["output.signoff"]).toBe("deployment");
    expect(formatEffectiveConfig(overridden.value)).toContain(
      "output.signoff = false  # deployment",
    );

    const unset = resolveEffectiveConfig({
      repoToml: BASE,
      repoPath: "/repo/ghostrail.toml",
      repoRoot: "/repo",
    });
    expect(unset.ok).toBe(true);
    if (!unset.ok) return;
    expect(unset.value.config.output.signoff).toBe(false);
    expect(formatEffectiveConfig(unset.value)).toContain("output.signoff = false  # default");
  });
});

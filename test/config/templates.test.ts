import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

function templateToml(name: string): Promise<string> {
  return readFile(
    fileURLToPath(new URL(`../../templates/${name}/ghostrail.toml`, import.meta.url)),
    "utf8",
  );
}

describe("shipped quickstart templates", () => {
  it("fix-bugs-local parses as a code factory with a CI gate", async () => {
    const result = parseConfig(await templateToml("fix-bugs-local"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.gate.commands.length).toBeGreaterThan(0);
    expect(result.value.output.draft).toBe(false);
    expect(result.value.backend.kind).toBe("local-worktree");
  });

  it("content-loop parses as a content factory: no gate, draft PRs, staged artifacts", async () => {
    const result = parseConfig(await templateToml("content-loop"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.gate.commands).toEqual([]);
    expect(result.value.output.draft).toBe(true);
    expect(result.value.artifacts.length).toBeGreaterThan(0);
  });
});

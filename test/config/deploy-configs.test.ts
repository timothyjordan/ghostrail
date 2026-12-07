import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

function repoFile(path: string): Promise<string> {
  return readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");
}

describe("shipped deployment configs parse", () => {
  it("the self-host ghostrail.toml is a valid code factory", async () => {
    const result = parseConfig(await repoFile("ghostrail.toml"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.factory.name).toBe("ghostrail");
    expect(result.value.gate.commands).toContain("pnpm test:unit");
    expect(result.value.output.autoMerge).toBe(false);
  });

  it.each([
    ["ghostrail.example.toml", false],
    ["templates/code/ghostrail.toml", false],
    ["templates/content/ghostrail.toml", true],
  ])("%s parses (draft=%s)", async (path, draft) => {
    const result = parseConfig(await repoFile(path));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.draft).toBe(draft);
  });

  it("the content template has no gate commands and opens drafts", async () => {
    const result = parseConfig(await repoFile("templates/content/ghostrail.toml"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.draft).toBe(true);
    expect(result.value.gate.commands).toEqual([]);
  });
});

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
    ["examples/echotime.ghostrail.toml", false],
    ["examples/tjwrite.ghostrail.toml", true],
    ["examples/research.ghostrail.toml", true],
  ])("%s parses (draft=%s)", async (path, draft) => {
    const result = parseConfig(await repoFile(path));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.draft).toBe(draft);
  });

  it("the content cutover configs stage shared artifacts and have no gate", async () => {
    for (const path of ["examples/tjwrite.ghostrail.toml", "examples/research.ghostrail.toml"]) {
      const result = parseConfig(await repoFile(path));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.artifacts.length).toBeGreaterThan(0);
      expect(result.value.gate.commands).toEqual([]);
    }
  });
});

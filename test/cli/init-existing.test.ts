import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("cmdInit into existing repo", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-existing-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("scaffolds into a fresh repo without copying the template README", async () => {
    const { streams } = capture();
    expect(await cmdInit(["code-local", "--repo", repo], streams, repo)).toBe(0);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain("[factory]");
    expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);
    expect(await exists(join(repo, "README.md"))).toBe(false);
  });

  it("preserves an existing ghostrail.toml but writes missing prompts", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "KEEP ME");
    const { streams } = capture();
    expect(await cmdInit(["code-local", "--repo", repo], streams, repo)).toBe(0);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toBe("KEEP ME");
    expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);
  });

  it("overwrites existing files with --force", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "KEEP ME");
    const { streams } = capture();
    expect(await cmdInit(["code-local", "--force", "--repo", repo], streams, repo)).toBe(0);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain("[factory]");
  });

  it("rejects an unknown template", async () => {
    const { streams } = capture();
    expect(await cmdInit(["nope", "--repo", repo], streams, repo)).toBe(1);
  });
});

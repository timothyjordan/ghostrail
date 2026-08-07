import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SKILL_DEST, cmdInit } from "../../src/cli/commands.js";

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

describe("cmdInit installs the bundled /ghostrail skill", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-skill-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("exposes SKILL_DEST as the repo-relative skill path", () => {
    expect(SKILL_DEST).toBe(join(".claude", "skills", "ghostrail", "SKILL.md"));
  });

  it("installs the skill by default and hints at /ghostrail customize", async () => {
    const { streams, out } = capture();
    expect(await cmdInit(["code-local", "--repo", repo], streams, repo)).toBe(0);

    const skill = await readFile(join(repo, SKILL_DEST), "utf8");
    expect(skill.length).toBeGreaterThan(0);
    expect(skill).toContain("---");
    expect(skill).toContain("name: ghostrail");
    expect(skill).toContain("customize");

    expect(out.join("")).toContain("/ghostrail customize");
  });

  it("--no-skill suppresses the skill but still scaffolds the template", async () => {
    const { streams, out } = capture();
    expect(await cmdInit(["code-local", "--no-skill", "--repo", repo], streams, repo)).toBe(0);

    expect(await exists(join(repo, SKILL_DEST))).toBe(false);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain("[factory]");
    expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);

    expect(out.join("")).not.toContain("/ghostrail customize");
  });

  it("preserves an existing skill file on a normal re-run", async () => {
    const dest = join(repo, SKILL_DEST);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, "KEEP ME");

    const { streams } = capture();
    expect(await cmdInit(["code-local", "--repo", repo], streams, repo)).toBe(0);
    expect(await readFile(dest, "utf8")).toBe("KEEP ME");
  });

  it("--force overwrites an existing skill file with the bundled one", async () => {
    const dest = join(repo, SKILL_DEST);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, "KEEP ME");

    const { streams } = capture();
    expect(await cmdInit(["code-local", "--force", "--repo", repo], streams, repo)).toBe(0);

    const skill = await readFile(dest, "utf8");
    expect(skill).not.toBe("KEEP ME");
    expect(skill).toContain("name: ghostrail");
  });
});

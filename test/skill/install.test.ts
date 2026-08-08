import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  GHOSTRAIL_SKILL,
  applySkillPlan,
  describePlan,
  planSkillInstall,
  readBundledSkill,
  uninstallSkill,
} from "../../src/skill/install.js";
// The clean-subagent author could not import these (independence barrier), so it
// declared structural stand-ins and cast at every call. Using the real types
// means a drift in the exported shapes fails here instead of being cast away.
import type { SkillPlan, SkillPlanOptions } from "../../src/skill/install.js";
import type { FsFacade } from "../../src/vendor/skilltend/fsFacade.js";
import type { PathCtx } from "../../src/vendor/skilltend/registry.js";

// ---------------------------------------------------------------------------
// In-memory FsFacade. Files live in a Map, directories in a Set. `dirExists`
// answering true for an agent's config dir is what marks that agent detected.
// ---------------------------------------------------------------------------

interface FakeFs extends FsFacade {
  files: Map<string, string>;
  dirs: Set<string>;
  links: Map<string, string>;
  /** Seed a file and the directory chain above it. */
  seedFile(p: string, content: string): void;
  /** Seed a directory and every parent. */
  seedDir(p: string): void;
}

function makeFakeFs(): FakeFs {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const links = new Map<string, string>();

  const addDirChain = (p: string): void => {
    let cur = path.resolve(p);
    for (;;) {
      dirs.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) return;
      cur = parent;
    }
  };

  const seedDir = (p: string): void => addDirChain(p);
  const seedFile = (p: string, content: string): void => {
    const abs = path.resolve(p);
    addDirChain(path.dirname(abs));
    files.set(abs, content);
  };

  const fake: FakeFs = {
    files,
    dirs,
    links,
    seedFile,
    seedDir,
    async readFile(p) {
      return files.get(path.resolve(p)) ?? null;
    },
    async writeFile(p, content) {
      seedFile(p, content);
    },
    async mkdirp(p) {
      addDirChain(p);
    },
    async lstat(p) {
      const abs = path.resolve(p);
      if (links.has(abs)) return { isSymbolicLink: true, isDirectory: false };
      if (files.has(abs)) return { isSymbolicLink: false, isDirectory: false };
      if (dirs.has(abs)) return { isSymbolicLink: false, isDirectory: true };
      return null;
    },
    async readlink(p) {
      return links.get(path.resolve(p)) ?? null;
    },
    async symlink(target, linkPath) {
      const abs = path.resolve(linkPath);
      addDirChain(path.dirname(abs));
      links.set(abs, target);
    },
    async rm(p) {
      const abs = path.resolve(p);
      const prefix = `${abs}${path.sep}`;
      files.delete(abs);
      links.delete(abs);
      dirs.delete(abs);
      for (const key of [...files.keys()]) if (key.startsWith(prefix)) files.delete(key);
      for (const key of [...links.keys()]) if (key.startsWith(prefix)) links.delete(key);
      for (const key of [...dirs]) if (key.startsWith(prefix)) dirs.delete(key);
    },
    async dirExists(p) {
      return dirs.has(path.resolve(p));
    },
  };
  return fake;
}

const CTX: PathCtx = { home: "/home/u", cwd: "/repo", env: {} };
const CLAUDE_DIR = "/home/u/.claude";
const CURSOR_DIR = "/home/u/.cursor";

const FOREIGN_SKILL = [
  "---",
  "name: someone-else",
  "description: A different product's skill. Not ours.",
  "metadata:",
  "  version: 9.9.9",
  "---",
  "",
  "# someone-else",
  "",
  "Do not touch this file.",
  "",
].join("\n");

async function plan(
  fs: FsFacade,
  opts: SkillPlanOptions = { scope: "global" },
): Promise<SkillPlan> {
  return planSkillInstall(CTX, opts, fs);
}

/** Swap the bundled skill's metadata version for a different one. */
function withDifferentVersion(bundled: string): string {
  const replaced = bundled.replace(/^(\s*version:\s*).*$/m, "$10.0.0-not-the-bundled-version");
  expect(replaced, "fixture: bundled skill must expose a version: line").not.toBe(bundled);
  expect(replaced).toMatch(/name:\s*ghostrail/);
  return replaced;
}

describe("GHOSTRAIL_SKILL identity", () => {
  it("installs under the ghostrail name using the SKILL.md convention", () => {
    expect(GHOSTRAIL_SKILL.name).toBe("ghostrail");
    expect(GHOSTRAIL_SKILL.filename).toBe("SKILL.md");
  });
});

describe("readBundledSkill", () => {
  it("returns non-empty frontmatter naming ghostrail with a metadata version", async () => {
    const content = await readBundledSkill();
    expect(typeof content).toBe("string");
    expect(content.length).toBeGreaterThan(0);
    expect(content.trim().length).toBeGreaterThan(0);
    expect(content).toMatch(/name:\s*ghostrail/);
    expect(content).toMatch(/metadata:/);
    expect(content).toMatch(/version:\s*\S+/);
    // The version must sit inside the metadata block, since it drives updates.
    const metadataOnward = content.slice(content.indexOf("metadata:"));
    expect(metadataOnward).toMatch(/version:\s*\S+/);
  });
});

describe("planSkillInstall / applySkillPlan (global scope)", () => {
  let fs: FakeFs;

  beforeEach(() => {
    fs = makeFakeFs();
    fs.seedDir(CLAUDE_DIR);
    fs.seedDir(CURSOR_DIR);
  });

  it("plans a create for every detected agent on a clean filesystem", async () => {
    const result = await plan(fs);
    expect(result.plans.length).toBeGreaterThan(0);
    for (const p of result.plans) expect(p.action).toBe("create");
    expect(result.upToDate).toBe(false);
  });

  it("writes the bundled skill to each managed path and reports them", async () => {
    const planned = await plan(fs);
    const bundled = await readBundledSkill();

    const applied = await applySkillPlan(planned, fs);

    for (const p of planned.plans) {
      const written = await fs.readFile(p.target.managedPath);
      expect(written, `expected a file at ${p.target.managedPath}`).not.toBeNull();
      expect(written).toBe(bundled);
    }
    const reported = JSON.stringify(applied);
    for (const p of planned.plans) expect(reported).toContain(p.target.managedPath);
  });

  it("is idempotent: re-planning after apply is unchanged and up to date", async () => {
    const first = await plan(fs);
    await applySkillPlan(first, fs);

    const second = await plan(fs);
    expect(second.plans.length).toBeGreaterThan(0);
    for (const p of second.plans) expect(p.action).toBe("unchanged");
    expect(second.upToDate).toBe(true);

    const before = new Map(fs.files);
    await applySkillPlan(second, fs);
    expect([...fs.files.entries()].sort()).toEqual([...before.entries()].sort());
  });

  it("detects an update when the installed metadata version differs", async () => {
    const first = await plan(fs);
    await applySkillPlan(first, fs);
    const bundled = await readBundledSkill();

    for (const p of first.plans) {
      await fs.writeFile(p.target.managedPath, withDifferentVersion(bundled));
    }

    const second = await plan(fs);
    expect(second.plans.length).toBeGreaterThan(0);
    for (const p of second.plans) expect(p.action).toBe("update");
    expect(second.upToDate).toBe(false);
  });

  it("flags a foreign skill as a conflict and never overwrites it", async () => {
    const first = await plan(fs);
    await applySkillPlan(first, fs);

    for (const p of first.plans) await fs.writeFile(p.target.managedPath, FOREIGN_SKILL);

    const second = await plan(fs);
    expect(second.plans.length).toBeGreaterThan(0);
    for (const p of second.plans) expect(p.action).toBe("conflict");

    await applySkillPlan(second, fs);
    for (const p of first.plans) {
      expect(await fs.readFile(p.target.managedPath)).toBe(FOREIGN_SKILL);
    }
  });

  it("does not report a conflict when force is set", async () => {
    const first = await plan(fs);
    await applySkillPlan(first, fs);
    for (const p of first.plans) await fs.writeFile(p.target.managedPath, FOREIGN_SKILL);

    const forced = await plan(fs, { scope: "global", force: true });
    expect(forced.plans.length).toBeGreaterThan(0);
    for (const p of forced.plans) expect(p.action).not.toBe("conflict");
  });
});

describe("describePlan", () => {
  it("returns one line per plan and names the conflict", async () => {
    const fs = makeFakeFs();
    fs.seedDir(CLAUDE_DIR);
    fs.seedDir(CURSOR_DIR);

    const clean = await plan(fs);
    const cleanLines = describePlan(clean.plans as never);
    expect(Array.isArray(cleanLines)).toBe(true);
    expect(cleanLines).toHaveLength(clean.plans.length);
    for (const line of cleanLines) expect(typeof line).toBe("string");

    await applySkillPlan(clean, fs);
    for (const p of clean.plans) await fs.writeFile(p.target.managedPath, FOREIGN_SKILL);

    const conflicted = await plan(fs);
    const lines = describePlan(conflicted.plans as never);
    expect(lines).toHaveLength(conflicted.plans.length);
    expect(lines.join("\n")).toMatch(/conflict/i);
  });
});

describe("uninstallSkill", () => {
  it("removes only our managed skill and leaves a foreign skill alone", async () => {
    const fs = makeFakeFs();
    // Only Claude is detected while we install, so only its path is ours.
    fs.seedDir(CLAUDE_DIR);

    const planned = await plan(fs);
    await applySkillPlan(planned, fs);
    const ourPaths = planned.plans.map((p) => p.target.managedPath);
    expect(ourPaths.length).toBeGreaterThan(0);

    // A different product parked its own skill at another agent's ghostrail path.
    const foreignPath = path.join(CURSOR_DIR, "skills", "ghostrail", "SKILL.md");
    fs.seedDir(CURSOR_DIR);
    fs.seedFile(foreignPath, FOREIGN_SKILL);
    expect(ourPaths).not.toContain(foreignPath);

    await uninstallSkill(CTX, "global", fs);

    for (const p of ourPaths) {
      expect(await fs.readFile(p), `expected ${p} to be removed`).toBeNull();
    }
    expect(await fs.readFile(foreignPath)).toBe(FOREIGN_SKILL);
  });
});

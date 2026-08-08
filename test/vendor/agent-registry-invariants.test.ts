import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_REGISTRY,
  type AgentEntry,
  DEFAULT_AGENT,
  type PathCtx,
  agentByName,
  localSkillsDir,
} from "../../src/vendor/skilltend/registry.js";

const ctx: PathCtx = { home: "/home/u", cwd: "/repo", env: {} };

/** True when `child` is the same as, or nested inside, `parent`. */
function isUnder(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** POSIX-style relative-path check: no leading slash, no `..` segment. */
function isSafeRelativePosix(p: string): boolean {
  if (p.length === 0) return false;
  if (p.startsWith("/")) return false;
  return !p.split("/").includes("..");
}

describe("AGENT_REGISTRY: registry-wide invariants", () => {
  it("has at least 40 entries", () => {
    expect(AGENT_REGISTRY.length).toBeGreaterThanOrEqual(40);
  });

  it("has unique names across the registry", () => {
    const names = AGENT_REGISTRY.map((e) => e.name);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dupes).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("DEFAULT_AGENT names an entry that exists in the registry", () => {
    expect(typeof DEFAULT_AGENT).toBe("string");
    expect(AGENT_REGISTRY.map((e) => e.name)).toContain(DEFAULT_AGENT);
    expect(agentByName(DEFAULT_AGENT)).toBeDefined();
  });

  it("returns undefined from agentByName for an unknown name", () => {
    expect(agentByName("definitely-not-an-agent")).toBeUndefined();
  });

  describe.each(AGENT_REGISTRY.map((entry) => [entry.name, entry] as const))(
    "entry %s",
    (_name: string, entry: AgentEntry) => {
      it("has a non-empty lowercase kebab name", () => {
        expect(typeof entry.name).toBe("string");
        expect(entry.name.length).toBeGreaterThan(0);
        expect(entry.name).toMatch(/^[a-z0-9-]+$/);
      });

      it("has a non-empty label", () => {
        expect(typeof entry.label).toBe("string");
        expect(entry.label.length).toBeGreaterThan(0);
      });

      it("has a non-empty relative localDir with no `..` segment", () => {
        expect(typeof entry.localDir).toBe("string");
        expect(entry.localDir.length).toBeGreaterThan(0);
        expect(entry.localDir.startsWith("/")).toBe(false);
        expect(entry.localDir.split("/")).not.toContain("..");
        expect(isSafeRelativePosix(entry.localDir)).toBe(true);
      });

      it("has a globalSkillsDir that is a non-empty absolute path", () => {
        const dir = entry.globalSkillsDir(ctx);
        expect(typeof dir).toBe("string");
        expect(dir.length).toBeGreaterThan(0);
        expect(path.isAbsolute(dir)).toBe(true);
      });

      it("has a globalSkillsDir under the home dir when env is empty", () => {
        const dir = entry.globalSkillsDir(ctx);
        expect(isUnder(ctx.home, dir)).toBe(true);
      });

      it("has a non-empty detectDirs of non-empty absolute paths", () => {
        const dirs = entry.detectDirs(ctx);
        expect(Array.isArray(dirs)).toBe(true);
        expect(dirs.length).toBeGreaterThan(0);
        for (const dir of dirs) {
          expect(typeof dir).toBe("string");
          expect(dir.length).toBeGreaterThan(0);
          expect(path.isAbsolute(dir)).toBe(true);
        }
      });

      it("resolves localSkillsDir to an absolute path under cwd", () => {
        const dir = localSkillsDir(entry, ctx);
        expect(path.isAbsolute(dir)).toBe(true);
        expect(isUnder(ctx.cwd, dir)).toBe(true);
      });

      it("round-trips through agentByName", () => {
        expect(agentByName(entry.name)).toBe(entry);
      });
    },
  );
});

describe("AGENT_REGISTRY: newly added agent paths", () => {
  const cases: Array<{ name: string; localDir: string; globalSkillsDir: string }> = [
    {
      name: "goose",
      localDir: ".goose/skills",
      globalSkillsDir: path.join("/home/u", ".config", "goose", "skills"),
    },
    {
      name: "crush",
      localDir: ".crush/skills",
      globalSkillsDir: path.join("/home/u", ".config", "crush", "skills"),
    },
    {
      name: "droid",
      localDir: ".factory/skills",
      globalSkillsDir: path.join("/home/u", ".factory", "skills"),
    },
    {
      name: "kilo",
      localDir: ".kilocode/skills",
      globalSkillsDir: path.join("/home/u", ".kilocode", "skills"),
    },
    {
      name: "amp",
      localDir: ".agents/skills",
      globalSkillsDir: path.join("/home/u", ".config", "agents", "skills"),
    },
    {
      name: "qwen-code",
      localDir: ".qwen/skills",
      globalSkillsDir: path.join("/home/u", ".qwen", "skills"),
    },
    {
      name: "trae",
      localDir: ".trae/skills",
      globalSkillsDir: path.join("/home/u", ".trae", "skills"),
    },
  ];

  it.each(cases)("pins $name paths", ({ name, localDir, globalSkillsDir }) => {
    const entry = agentByName(name);
    expect(entry, `expected registry entry for "${name}"`).toBeDefined();
    if (!entry) return;
    expect(entry.localDir).toBe(localDir);
    expect(entry.globalSkillsDir(ctx)).toBe(globalSkillsDir);
    expect(localSkillsDir(entry, ctx)).toBe(path.join("/repo", localDir));
  });

  it("honours XDG_CONFIG_HOME for config-home-based agents", () => {
    const xdgCtx: PathCtx = {
      home: "/home/u",
      cwd: "/repo",
      env: { XDG_CONFIG_HOME: "/custom/xdg" },
    };
    const goose = agentByName("goose");
    expect(goose).toBeDefined();
    if (!goose) return;
    expect(goose.globalSkillsDir(xdgCtx)).toBe(path.join("/custom/xdg", "goose", "skills"));
  });
});

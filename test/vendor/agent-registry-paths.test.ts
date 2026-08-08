import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_REGISTRY,
  type AgentEntry,
  type PathCtx,
  agentByName,
  localSkillsDir,
  sharedSkillsDir,
} from "../../src/vendor/skilltend/registry.js";

/**
 * Pins the agent skill-directory map from the specification.
 *
 * Why these are pinned: this registry says where each coding agent looks for
 * skills. A wrong path means we write a skill somewhere the agent never reads,
 * and nothing fails loudly. The reference is vercel-labs/skills (`src/agents.ts`),
 * whose agent list is maintained by PRs from the agent authors themselves.
 *
 * The asymmetry that makes this easy to get wrong: inside a *project*, many
 * agents read the shared cross-agent `.agents/skills` convention, but in the
 * *home* directory each agent still keeps its own directory. Sharing a project
 * dir does not imply sharing a global one.
 *
 * Expected paths are composed with `node:path.join` rather than slash literals
 * so the assertions stay honest on any platform.
 */

const HOME = path.join(path.sep, "home", "u");
const CWD = path.join(path.sep, "repo");

const ctx: PathCtx = { home: HOME, cwd: CWD, env: {} };

const AGENT_KEYS = [
  "claude",
  "cursor",
  "copilot",
  "gemini",
  "codex",
  "windsurf",
  "antigravity",
  "cline",
  "opencode",
  "roo",
  "zed",
] as const;

type AgentKey = (typeof AGENT_KEYS)[number];

/** Project-relative skills dir, per the spec table. */
const LOCAL_DIRS: Record<AgentKey, string> = {
  claude: path.join(".claude", "skills"),
  cursor: path.join(".agents", "skills"),
  copilot: path.join(".agents", "skills"),
  gemini: path.join(".agents", "skills"),
  codex: path.join(".agents", "skills"),
  windsurf: path.join(".windsurf", "skills"),
  antigravity: path.join(".agents", "skills"),
  cline: path.join(".agents", "skills"),
  opencode: path.join(".agents", "skills"),
  roo: path.join(".roo", "skills"),
  zed: path.join(".agents", "skills"),
};

/** Absolute, home-based global skills dir, per the spec table. */
const GLOBAL_DIRS: Record<AgentKey, string> = {
  claude: path.join(HOME, ".claude", "skills"),
  cursor: path.join(HOME, ".cursor", "skills"),
  copilot: path.join(HOME, ".copilot", "skills"),
  gemini: path.join(HOME, ".gemini", "skills"),
  codex: path.join(HOME, ".codex", "skills"),
  windsurf: path.join(HOME, ".codeium", "windsurf", "skills"),
  antigravity: path.join(HOME, ".gemini", "antigravity", "skills"),
  cline: path.join(HOME, ".agents", "skills"),
  opencode: path.join(HOME, ".config", "opencode", "skills"),
  roo: path.join(HOME, ".roo", "skills"),
  zed: path.join(HOME, ".agents", "skills"),
};

/**
 * Resolve an entry by key without assuming whether AGENT_REGISTRY is an array
 * or a keyed record. The spec only promises "has an entry for each key".
 */
function registryEntries(): AgentEntry[] {
  const registry = AGENT_REGISTRY as unknown;
  return Array.isArray(registry)
    ? (registry as AgentEntry[])
    : (Object.values(registry as Record<string, AgentEntry>) as AgentEntry[]);
}

function requireEntry(key: string): AgentEntry {
  const entry = agentByName(key);
  if (!entry) throw new Error(`no registry entry for agent key "${key}"`);
  return entry;
}

describe("agent registry: membership", () => {
  it("exposes an entry for every specified agent key", () => {
    const names = registryEntries()
      .map((entry) => entry.name)
      .sort();
    expect(names).toEqual(expect.arrayContaining([...AGENT_KEYS].sort()));
  });

  it.each([...AGENT_KEYS])("agentByName(%s) returns the registry entry", (key) => {
    const entry = agentByName(key);
    expect(entry, `agentByName(${key}) returned nothing`).toBeTruthy();
    expect(entry?.name).toBe(key);
    expect(registryEntries()).toContain(entry);
  });
});

describe("agent registry: entry shape", () => {
  it.each([...AGENT_KEYS])("%s has a non-empty name, label and localDir", (key) => {
    const entry = requireEntry(key);
    expect(typeof entry.name).toBe("string");
    expect(entry.name.length).toBeGreaterThan(0);
    expect(typeof entry.label).toBe("string");
    expect(entry.label.length).toBeGreaterThan(0);
    expect(typeof entry.localDir).toBe("string");
    expect(entry.localDir.length).toBeGreaterThan(0);
  });

  it.each([...AGENT_KEYS])("%s detectDirs(ctx) is a non-empty list of absolute paths", (key) => {
    const entry = requireEntry(key);
    const dirs = entry.detectDirs(ctx);
    expect(Array.isArray(dirs)).toBe(true);
    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) {
      expect(typeof dir).toBe("string");
      expect(dir.length).toBeGreaterThan(0);
      expect(path.isAbsolute(dir), `detectDirs for ${key} returned relative path: ${dir}`).toBe(
        true,
      );
    }
  });
});

describe("agent registry: project-local skills dirs", () => {
  it.each([...AGENT_KEYS])("%s localDir field matches the spec", (key) => {
    const entry = requireEntry(key);
    expect(entry.localDir).toBe(LOCAL_DIRS[key]);
  });

  it.each([...AGENT_KEYS])("%s localSkillsDir joins the local dir onto cwd", (key) => {
    const entry = requireEntry(key);
    expect(localSkillsDir(entry, ctx)).toBe(path.join(CWD, LOCAL_DIRS[key]));
  });
});

describe("agent registry: global skills dirs", () => {
  it.each([...AGENT_KEYS])("%s globalSkillsDir matches the spec", (key) => {
    const entry = requireEntry(key);
    expect(entry.globalSkillsDir(ctx)).toBe(GLOBAL_DIRS[key]);
  });

  it.each([...AGENT_KEYS])("%s globalSkillsDir is absolute", (key) => {
    const entry = requireEntry(key);
    expect(path.isAbsolute(entry.globalSkillsDir(ctx))).toBe(true);
  });
});

describe("agent registry: the project/global asymmetry", () => {
  // These four share the cross-agent `.agents/skills` convention inside a
  // project but keep their own directory at home. Collapsing the two scopes
  // into one value is the specific regression this pins against.
  const SHARED_LOCAL_OWN_GLOBAL = ["cursor", "copilot", "gemini", "opencode"];
  const homeAgentsDir = path.join(HOME, ".agents");

  it.each(SHARED_LOCAL_OWN_GLOBAL)("%s uses the shared .agents/skills dir in a project", (key) => {
    const entry = requireEntry(key);
    expect(entry.localDir).toBe(path.join(".agents", "skills"));
    expect(localSkillsDir(entry, ctx)).toBe(sharedSkillsDir(ctx, "local"));
  });

  it.each(SHARED_LOCAL_OWN_GLOBAL)("%s does NOT put its global dir under ~/.agents", (key) => {
    const entry = requireEntry(key);
    const globalDir = entry.globalSkillsDir(ctx);
    expect(globalDir).not.toBe(sharedSkillsDir(ctx, "global"));
    const relative = path.relative(homeAgentsDir, globalDir);
    const isUnderHomeAgents =
      relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
    expect(
      isUnderHomeAgents,
      `${key} globalSkillsDir unexpectedly under ~/.agents: ${globalDir}`,
    ).toBe(false);
  });

  it.each(SHARED_LOCAL_OWN_GLOBAL)("%s local and global scopes genuinely differ", (key) => {
    const entry = requireEntry(key);
    expect(entry.globalSkillsDir(ctx)).not.toBe(localSkillsDir(entry, ctx));
  });
});

describe("sharedSkillsDir", () => {
  it("resolves the global shared dir under home", () => {
    expect(sharedSkillsDir(ctx, "global")).toBe(path.join(HOME, ".agents", "skills"));
  });

  it("resolves the local shared dir under cwd", () => {
    expect(sharedSkillsDir(ctx, "local")).toBe(path.join(CWD, ".agents", "skills"));
  });
});

describe("agent registry: environment overrides", () => {
  it("honours CLAUDE_CONFIG_DIR for claude's global dir", () => {
    const configDir = path.join(path.sep, "custom", "claude");
    const overridden: PathCtx = { ...ctx, env: { CLAUDE_CONFIG_DIR: configDir } };
    expect(requireEntry("claude").globalSkillsDir(overridden)).toBe(path.join(configDir, "skills"));
  });

  it("honours CODEX_HOME for codex's global dir", () => {
    const codexHome = path.join(path.sep, "custom", "codex");
    const overridden: PathCtx = { ...ctx, env: { CODEX_HOME: codexHome } };
    expect(requireEntry("codex").globalSkillsDir(overridden)).toBe(path.join(codexHome, "skills"));
  });

  it("honours XDG_CONFIG_HOME for opencode's global dir", () => {
    const xdg = path.join(path.sep, "custom", "xdg");
    const overridden: PathCtx = { ...ctx, env: { XDG_CONFIG_HOME: xdg } };
    expect(requireEntry("opencode").globalSkillsDir(overridden)).toBe(
      path.join(xdg, "opencode", "skills"),
    );
  });
});

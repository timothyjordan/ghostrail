// Vendored from timothyjordan/a14y @ 07ef2bbb8593
// (packages/apps/cli/src/skills/detect.ts), Apache-2.0.
//
// This directory is the future `skilltend` package: a white-label engine for
// installing and maintaining ONE agent skill across coding agents. It contains
// no skills of its own and no product name — the caller supplies the skill's
// identity. Keep changes here minimal and mechanical so the eventual extraction
// to a standalone package stays a directory move (see TJ-1464).
import path from "node:path";
import { parseSkillName, parseSkillVersion } from "./frontmatter.js";
import type { FsFacade } from "./fsFacade.js";
import { type Scope, type SkillTarget, SkillsConfigError, skillDir, skillFile } from "./paths.js";
import {
  AGENT_REGISTRY,
  type AgentEntry,
  type PathCtx,
  type SkillIdentity,
  agentByName,
  localSkillsDir,
  sharedSkillsDir,
} from "./registry.js";

export type InstallMethod = "copy" | "link";

function requireBase(ctx: PathCtx, scope: Scope): void {
  if (scope === "global" && !ctx.home) {
    throw new SkillsConfigError(
      "Could not determine your home directory. Pass --target <dir> or use --local.",
    );
  }
  if (scope === "local" && !ctx.cwd) {
    throw new SkillsConfigError("Could not determine the current directory.");
  }
}

function agentSkillsDir(a: AgentEntry, scope: Scope, ctx: PathCtx): string {
  return scope === "global" ? a.globalSkillsDir(ctx) : localSkillsDir(a, ctx);
}

/** Copy targets: a real SKILL.md in each agent's own skills dir (deduped). */
function buildCopyTargets(
  agents: AgentEntry[],
  scope: Scope,
  ctx: PathCtx,
  skill: SkillIdentity,
): SkillTarget[] {
  const byPath = new Map<string, { agents: string[]; labels: string[] }>();
  for (const a of agents) {
    const file = skillFile(agentSkillsDir(a, scope, ctx), skill);
    const hit = byPath.get(file);
    if (hit) {
      hit.agents.push(a.name);
      hit.labels.push(a.label);
    } else {
      byPath.set(file, { agents: [a.name], labels: [a.label] });
    }
  }
  const scopeRoot = path.resolve(scope === "global" ? ctx.home : ctx.cwd);
  return [...byPath.entries()].map(([managedPath, v]) => ({
    kind: "copy" as const,
    agents: v.agents,
    label: v.labels.join(" + "),
    managedPath,
    scope,
    scopeRoot,
  }));
}

/**
 * Link targets: one canonical SKILL.md in the shared `.agents/skills` dir, plus
 * a symlink from every other agent's skill dir to it. Agents whose skills dir
 * *is* the shared dir are served by the canonical directly (no extra symlink).
 */
function buildLinkTargets(
  agents: AgentEntry[],
  scope: Scope,
  ctx: PathCtx,
  skill: SkillIdentity,
): SkillTarget[] {
  const scopeRoot = path.resolve(scope === "global" ? ctx.home : ctx.cwd);
  const shared = sharedSkillsDir(ctx, scope);
  const canonicalDir = skillDir(shared, skill);
  const canonicalFile = skillFile(shared, skill);

  const direct: string[] = [];
  const links = new Map<string, { agents: string[]; labels: string[] }>();
  for (const a of agents) {
    const dir = agentSkillsDir(a, scope, ctx);
    if (path.resolve(dir) === path.resolve(shared)) {
      direct.push(a.label);
      continue;
    }
    const linkPath = skillDir(dir, skill);
    const hit = links.get(linkPath);
    if (hit) {
      hit.agents.push(a.name);
      hit.labels.push(a.label);
    } else {
      links.set(linkPath, { agents: [a.name], labels: [a.label] });
    }
  }

  const canonical: SkillTarget = {
    kind: "canonical",
    agents: ["shared"],
    label: direct.length ? `Shared + ${direct.join(" + ")}` : "Shared (.agents/skills)",
    managedPath: canonicalFile,
    scope,
    scopeRoot,
  };
  const linkTargets: SkillTarget[] = [...links.entries()].map(([managedPath, v]) => ({
    kind: "link" as const,
    agents: v.agents,
    label: v.labels.join(" + "),
    managedPath,
    linkTo: canonicalDir,
    scope,
    scopeRoot,
  }));
  return [canonical, ...linkTargets];
}

/** Build install targets for the given agents, scope, and method. */
export function buildTargets(
  agents: AgentEntry[],
  scope: Scope,
  ctx: PathCtx,
  skill: SkillIdentity,
  method: InstallMethod = "copy",
): SkillTarget[] {
  requireBase(ctx, scope);
  return method === "link"
    ? buildLinkTargets(agents, scope, ctx, skill)
    : buildCopyTargets(agents, scope, ctx, skill);
}

export interface DetectMatch {
  agent: AgentEntry;
  /** The marker directory that matched (shown to the user). */
  dir: string;
}

/** Detect configured agents along with the marker dir that matched. */
export async function detectAgentMatches(ctx: PathCtx, fs: FsFacade): Promise<DetectMatch[]> {
  const matches: DetectMatch[] = [];
  for (const a of AGENT_REGISTRY) {
    for (const dir of a.detectDirs(ctx)) {
      if (await fs.dirExists(dir)) {
        matches.push({ agent: a, dir });
        break;
      }
    }
  }
  return matches;
}

/** Detect which registered agents are configured under the given scope. */
export async function detectAgents(ctx: PathCtx, fs: FsFacade): Promise<AgentEntry[]> {
  return (await detectAgentMatches(ctx, fs)).map((m) => m.agent);
}

/** Targets for an explicit `--agent <name>` selection. Throws on unknown names. */
export function agentTargets(
  names: string[],
  scope: Scope,
  ctx: PathCtx,
  skill: SkillIdentity,
  method: InstallMethod = "copy",
): SkillTarget[] {
  const agents: AgentEntry[] = [];
  for (const name of names) {
    const entry = agentByName(name);
    if (!entry) {
      const known = AGENT_REGISTRY.map((a) => a.name).join(", ");
      throw new SkillsConfigError(`Unknown agent "${name}". Known agents: ${known}.`);
    }
    if (!agents.includes(entry)) agents.push(entry);
  }
  return buildTargets(agents, scope, ctx, skill, method);
}

/** Single target for an explicit `--target <dir>` (bypasses scope + registry). */
export function explicitTarget(dir: string, ctx: PathCtx, skill: SkillIdentity): SkillTarget {
  const skillsDir = path.resolve(ctx.cwd || ".", dir);
  return {
    kind: "copy",
    agents: ["custom"],
    label: `custom target (${dir})`,
    managedPath: skillFile(skillsDir, skill),
    scopeRoot: path.dirname(skillsDir),
  };
}

export interface RemovalTarget {
  agents: string[];
  label: string;
  /** The skill directory or symlink to remove. */
  path: string;
  kind: "link" | "dir";
  version: string | null;
}

/**
 * Find every place the skill is installed under the given scope — the
 * shared `.agents/skills` dir and each registered agent's skills dir — whether
 * it's a real copy or a symlink. Foreign directories of the same name (not our skill) are
 * ignored so uninstall never deletes someone else's files.
 */
export async function scanInstalled(
  ctx: PathCtx,
  scope: Scope,
  fs: FsFacade,
  skill: SkillIdentity,
): Promise<RemovalTarget[]> {
  requireBase(ctx, scope);
  // Candidate skills dirs: the shared dir plus every agent's own dir.
  const candidates: Array<{ skillsDir: string; label: string; agent: string }> = [
    { skillsDir: sharedSkillsDir(ctx, scope), label: "Shared (.agents/skills)", agent: "shared" },
    ...AGENT_REGISTRY.map((a) => ({
      skillsDir: agentSkillsDir(a, scope, ctx),
      label: a.label,
      agent: a.name,
    })),
  ];

  const byPath = new Map<
    string,
    { agents: string[]; labels: string[]; kind: "link" | "dir"; version: string | null }
  >();
  for (const c of candidates) {
    const dir = skillDir(c.skillsDir, skill);
    const seen = byPath.get(dir);
    if (seen) {
      seen.agents.push(c.agent);
      seen.labels.push(c.label);
      continue;
    }
    const st = await fs.lstat(dir);
    if (!st) continue;
    if (st.isSymbolicLink) {
      byPath.set(dir, { agents: [c.agent], labels: [c.label], kind: "link", version: null });
    } else if (st.isDirectory) {
      const content = await fs.readFile(skillFile(c.skillsDir, skill));
      if (content && parseSkillName(content) === skill.name) {
        byPath.set(dir, {
          agents: [c.agent],
          labels: [c.label],
          kind: "dir",
          version: parseSkillVersion(content),
        });
      }
    }
  }

  return [...byPath.entries()].map(([p, v]) => ({
    agents: v.agents,
    label: v.labels.join(" + "),
    path: p,
    kind: v.kind,
    version: v.version,
  }));
}

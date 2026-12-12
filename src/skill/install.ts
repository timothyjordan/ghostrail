import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  type ApplyResult,
  applyPlans,
  isUpToDate,
  planTargets,
} from "../vendor/skilltend/apply.js";
import {
  agentTargets,
  buildTargets,
  detectAgents,
  scanInstalled,
} from "../vendor/skilltend/detect.js";
import { type FsFacade, nodeFs } from "../vendor/skilltend/fsFacade.js";
import type { Scope, SkillTarget } from "../vendor/skilltend/paths.js";
import type { TargetPlan } from "../vendor/skilltend/plan.js";
import {
  DEFAULT_AGENT,
  type PathCtx,
  agentByName,
  skillIdentity,
} from "../vendor/skilltend/registry.js";

/**
 * Ghostrail's adapter over the white-label skilltend engine. Everything
 * ghostrail-specific lives here — the skill's identity, where its content ships,
 * and how the plan is worded — so the engine underneath stays generic.
 */

/** The identity of the skill ghostrail installs. */
export const GHOSTRAIL_SKILL = skillIdentity("ghostrail");

/** Read the `SKILL.md` bundled in the package. */
export async function readBundledSkill(): Promise<string> {
  return readFile(
    fileURLToPath(new URL("../../skill/ghostrail/SKILL.md", import.meta.url)),
    "utf8",
  );
}

/** Build the path context the engine resolves agent directories against. */
export function pathCtx(env: Record<string, string | undefined>, cwd: string): PathCtx {
  return { home: homedir(), cwd, env };
}

export interface SkillPlanOptions {
  /** `global` installs under the home dir; `local` commits it with the repo. */
  scope: Scope;
  /** Explicit agent keys; when omitted, detected agents (or the default) are used. */
  agents?: readonly string[];
  /** One shared copy in `.agents/skills`, symlinked from each agent. */
  link?: boolean;
  force?: boolean;
}

export interface SkillPlan {
  targets: SkillTarget[];
  plans: TargetPlan[];
  content: string;
  /** True when every target is already current — nothing to do. */
  upToDate: boolean;
}

/**
 * Work out which agents to install for and what installing would change.
 * Read-only: nothing is written until {@link applySkillPlan}.
 *
 * When no agents are named we install for the ones actually configured on this
 * machine, falling back to the default agent so a fresh environment still gets
 * something useful rather than silently doing nothing.
 */
export async function planSkillInstall(
  ctx: PathCtx,
  options: SkillPlanOptions,
  fs: FsFacade = nodeFs,
): Promise<SkillPlan> {
  const content = await readBundledSkill();
  const method = options.link === true ? "link" : "copy";

  let targets: SkillTarget[];
  if (options.agents !== undefined && options.agents.length > 0) {
    targets = agentTargets([...options.agents], options.scope, ctx, GHOSTRAIL_SKILL, method);
  } else {
    const detected = await detectAgents(ctx, fs);
    const agents = detected.length > 0 ? detected : [agentByName(DEFAULT_AGENT)].filter(isEntry);
    targets = buildTargets(agents, options.scope, ctx, GHOSTRAIL_SKILL, method);
  }

  const plans = await planTargets(targets, content, GHOSTRAIL_SKILL, fs, options.force ?? false);
  return { targets, plans, content, upToDate: isUpToDate(plans) };
}

function isEntry<T>(value: T | undefined): value is T {
  return value !== undefined;
}

/** Write a plan produced by {@link planSkillInstall}. */
export async function applySkillPlan(plan: SkillPlan, fs: FsFacade = nodeFs): Promise<ApplyResult> {
  return applyPlans(plan.plans, plan.content, fs);
}

/**
 * List every place ghostrail's skill is installed under `scope`, verified by
 * frontmatter so foreign skills are never reported.
 */
export async function listInstalledSkills(
  ctx: PathCtx,
  scope: Scope,
  fs: FsFacade = nodeFs,
): Promise<Array<{ path: string; label: string; kind: "link" | "dir"; version: string | null }>> {
  const found = await scanInstalled(ctx, scope, fs, GHOSTRAIL_SKILL);
  return found.map((t) => ({ path: t.path, label: t.label, kind: t.kind, version: t.version }));
}

/**
 * Remove ghostrail's skill from every place it is installed under `scope`.
 *
 * Only the paths `scanInstalled` verified as *ours* are removed. It checks each
 * candidate's frontmatter `name` against our identity, so a directory that
 * happens to share the name but holds someone else's skill is left alone. Do not
 * "simplify" this into removing from every agent directory — that deletes
 * foreign files.
 */
export async function uninstallSkill(
  ctx: PathCtx,
  scope: Scope,
  fs: FsFacade = nodeFs,
): Promise<string[]> {
  const found = await scanInstalled(ctx, scope, fs, GHOSTRAIL_SKILL);
  const removed: string[] = [];
  for (const target of found) {
    await fs.rm(target.path);
    removed.push(target.path);
  }
  return removed;
}

/** One human-readable line per target, for the checklist shown before writing. */
export function describePlan(plans: readonly TargetPlan[]): string[] {
  return plans.map((p) => {
    const where = `${p.target.label} — ${p.target.managedPath}`;
    switch (p.action) {
      case "create":
        return `  install   ${where}`;
      case "update":
        return `  update    ${where}${versionArrow(p)}`;
      case "unchanged":
        return `  current   ${where}`;
      case "conflict":
        return `  CONFLICT  ${where}\n            ${p.conflictReason ?? "refusing to overwrite"}`;
    }
  });
}

function versionArrow(plan: TargetPlan): string {
  const { oldVersion, newVersion } = plan;
  if (oldVersion === null && newVersion === null) return "";
  return `  (${oldVersion ?? "?"} -> ${newVersion ?? "?"})`;
}

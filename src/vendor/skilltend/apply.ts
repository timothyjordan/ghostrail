// Part of the future `skilltend` package. Not vendored from a14y: a14y keeps
// this orchestration inside its 786-line CLI `index.ts`, mixed with presentation.
// Here it is engine logic — build plans, then apply them — so the library decides
// *what* happens and the consuming product decides how to say it.

import path from "node:path";
import { parseSkillVersion } from "./frontmatter.js";
import type { FsFacade } from "./fsFacade.js";
import { type Scope, type SkillTarget, skillDir } from "./paths.js";
import { type TargetPlan, planFile, planLink } from "./plan.js";
import type { SkillIdentity } from "./registry.js";

/** Max ancestor levels above managedPath to check when scopeRoot is absent or disjoint. */
const MAX_ANCESTOR_DEPTH = 3;

async function hasSymlinkComponent(
  managedPath: string,
  scopeRoot: string | undefined,
  scope: Scope | undefined,
  fs: FsFacade,
): Promise<boolean> {
  const absTarget = path.resolve(managedPath);

  // In global scope, users commonly manage ~/.claude, ~/.agents, or ~/.codex
  // via dotfile-manager symlinks. Always guard the skill file and its own
  // skill directory, but do not reject symlinked agent config ancestors.
  if (scope === "global") {
    const skillDirPath = path.dirname(absTarget);
    const candidates = skillDirPath === absTarget ? [absTarget] : [absTarget, skillDirPath];
    for (const candidate of candidates) {
      const st = await fs.lstat(candidate);
      if (st?.isSymbolicLink) return true;
    }
    return false;
  }

  if (scopeRoot !== undefined) {
    const absRoot = path.resolve(scopeRoot);
    const rel = path.relative(absRoot, absTarget);
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      const segments = rel.split(path.sep).filter((s) => s.length > 0);
      let cursor = absRoot;
      for (const segment of segments) {
        cursor = path.join(cursor, segment);
        const st = await fs.lstat(cursor);
        if (st?.isSymbolicLink) return true;
      }
      return false;
    }
  }

  let cursor = absTarget;
  for (let depth = 0; depth <= MAX_ANCESTOR_DEPTH; depth++) {
    const st = await fs.lstat(cursor);
    if (st?.isSymbolicLink) return true;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return false;
}

/** Inspect each target and decide what installing `content` would do. Read-only. */
export async function planTargets(
  targets: readonly SkillTarget[],
  content: string,
  skill: SkillIdentity,
  fs: FsFacade,
  force = false,
): Promise<TargetPlan[]> {
  const fetchedVersion = parseSkillVersion(content);
  const plans: TargetPlan[] = [];

  for (const target of targets) {
    if (target.kind === "link") {
      const st = await fs.lstat(target.managedPath);
      const existing =
        st === null
          ? ({ kind: "absent" } as const)
          : st.isSymbolicLink
            ? ({ kind: "symlink", linkTarget: await fs.readlink(target.managedPath) } as const)
            : ({ kind: "other" } as const);
      plans.push(planLink({ target, fetchedVersion, existing, force }));
      continue;
    }

    // copy / canonical: a real SKILL.md file.
    const current = await fs.readFile(target.managedPath);
    // In local (project) scope, a symlink anywhere on the way from scopeRoot
    // to managedPath could redirect writes outside an untrusted repo; in global
    // scope, only the skill directory and SKILL.md itself are checked so
    // dotfile-manager symlinks on ~/.claude, ~/.agents, or ~/.codex still work.
    const isSymlink = await hasSymlinkComponent(
      target.managedPath,
      target.scopeRoot,
      target.scope,
      fs,
    );
    plans.push(planFile({ skill, target, fetched: content, current, isSymlink, force }));
  }
  return plans;
}

/** What `applyPlans` actually did, for the caller to report. */
export interface ApplyResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  /** Conflicts are never written; they are returned for the caller to explain. */
  conflicts: TargetPlan[];
}

/**
 * Write the plans. `create` and `update` are applied; `unchanged` is a no-op
 * (which is what makes re-running safe); `conflict` is refused and reported, so
 * a foreign file is never clobbered without `--force`.
 */
export async function applyPlans(
  plans: readonly TargetPlan[],
  content: string,
  fs: FsFacade,
): Promise<ApplyResult> {
  const result: ApplyResult = { created: [], updated: [], unchanged: [], conflicts: [] };

  for (const plan of plans) {
    const { target, action } = plan;
    if (action === "conflict") {
      result.conflicts.push(plan);
      continue;
    }
    if (action === "unchanged") {
      result.unchanged.push(target.managedPath);
      continue;
    }

    if (target.kind === "link") {
      if (target.linkTo === undefined) continue;
      await fs.mkdirp(path.dirname(target.managedPath));
      // Replace whatever is there; planLink already refused unless it was ours
      // or the caller passed --force.
      await fs.rm(target.managedPath);
      await fs.symlink(target.linkTo, target.managedPath);
    } else {
      await fs.mkdirp(path.dirname(target.managedPath));
      await fs.writeFile(target.managedPath, content);
    }
    (action === "create" ? result.created : result.updated).push(target.managedPath);
  }
  return result;
}

/** Remove the skill from each directory. Returns the paths actually removed. */
export async function removeSkill(
  skillsDirs: readonly string[],
  skill: SkillIdentity,
  fs: FsFacade,
): Promise<string[]> {
  const removed: string[] = [];
  for (const dir of skillsDirs) {
    const target = skillDir(dir, skill);
    if ((await fs.lstat(target)) === null) continue;
    await fs.rm(target);
    removed.push(target);
  }
  return removed;
}

/** True when nothing would change — the "already up to date" case for `--check`. */
export function isUpToDate(plans: readonly TargetPlan[]): boolean {
  return plans.length > 0 && plans.every((p) => p.action === "unchanged");
}

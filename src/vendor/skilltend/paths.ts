// Vendored from timothyjordan/a14y @ 07ef2bbb8593
// (packages/apps/cli/src/skills/paths.ts), Apache-2.0.
//
// This directory is the future `skilltend` package: a white-label engine for
// installing and maintaining ONE agent skill across coding agents. It contains
// no skills of its own and no product name — the caller supplies the skill's
// identity. Keep changes here minimal and mechanical so the eventual extraction
// to a standalone package stays a directory move (see TJ-1464).
import path from "node:path";
import type { SkillIdentity } from "./registry.js";

export type Scope = "global" | "local";

export class SkillsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillsConfigError";
  }
}

export type TargetKind = "copy" | "canonical" | "link";

export interface SkillTarget {
  /**
   * - `copy`: a real SKILL.md written into the agent's own skills dir.
   * - `canonical`: the single shared SKILL.md (`.agents/skills/<name>/SKILL.md`)
   *   used by the symlink install mode.
   * - `link`: a symlink at an agent's skill dir pointing at the canonical dir.
   */
  kind: TargetKind;
  /** Agent keys served by this target (>1 when they share a path). */
  agents: string[];
  /** Combined human label, e.g. "Cline + Zed". */
  label: string;
  /** copy/canonical: the SKILL.md file path. link: the symlink path. */
  managedPath: string;
  /** link only: absolute canonical skill directory the symlink points at. */
  linkTo?: string;
  /** Optional install scope ("global" or "local") for symlink ancestor policy. */
  scope?: Scope;
  /** Optional scope root boundary (e.g. home or repo cwd) for ancestor symlink checks. */
  scopeRoot?: string;
}

/** `<skillsDir>/<name>/SKILL.md`. */
export function skillFile(skillsDir: string, skill: SkillIdentity): string {
  return path.join(skillsDir, skill.name, skill.filename);
}

/** `<skillsDir>/<name>`. */
export function skillDir(skillsDir: string, skill: SkillIdentity): string {
  return path.join(skillsDir, skill.name);
}

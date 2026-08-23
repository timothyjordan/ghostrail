import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ClaudeMdSection,
  type SettingsKeyReport,
  classifyClaudeMdSections,
  classifySettingsKeys,
  composeFactoryClaudeMd,
  composeFactorySettings,
  splitSections,
} from "./classify.js";

export interface SkillReport {
  name: string;
  pin: boolean;
}

/**
 * Skills pinned by default when `--pin` names none explicitly. Shared by
 * `claude-setup` (which uses it directly) and `doctor` (which recomputes
 * `missingPins` against the same list, since claude-setup's own report of a
 * missing pin is otherwise only ever seen once, at write time).
 */
export const DEFAULT_CLAUDE_PINS = ["testbotpro"] as const;

/** A proposal for the factory Claude profile, derived from an existing ~/.claude. */
export interface SetupProposal {
  sourceHome: string;
  profileDir: string;
  claudeMd: { present: boolean; sections: ClaudeMdSection[] };
  settings: { present: boolean; keys: SettingsKeyReport[] };
  skills: SkillReport[];
  /** Skills requested via --pin that are not installed in the source ~/.claude/skills. */
  missingPins: string[];
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function listDirs(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Inspect the source `~/.claude` and propose a factory profile: which CLAUDE.md
 * sections to keep vs drop (interactive-only), which settings carry over, and
 * which installed skills to pin. Pure inspection; writes nothing.
 */
export async function buildProposal(
  sourceHome: string,
  profileDir: string,
  pin: readonly string[],
): Promise<SetupProposal> {
  const claudeDir = join(sourceHome, ".claude");

  const mdRaw = await readIfPresent(join(claudeDir, "CLAUDE.md"));
  const sections = mdRaw === undefined ? [] : classifyClaudeMdSections(splitSections(mdRaw));

  const settingsRaw = await readIfPresent(join(claudeDir, "settings.json"));
  let settingsKeys: SettingsKeyReport[] = [];
  if (settingsRaw !== undefined) {
    try {
      const parsed = JSON.parse(settingsRaw) as unknown;
      if (parsed !== null && typeof parsed === "object") {
        settingsKeys = classifySettingsKeys(parsed as Record<string, unknown>);
      }
    } catch {
      // malformed settings: report nothing
    }
  }

  const installed = await listDirs(join(claudeDir, "skills"));
  const pinSet = new Set(pin);
  const skills = installed.map((name) => ({ name, pin: pinSet.has(name) }));
  const missingPins = pin.filter((name) => !installed.includes(name));

  return {
    sourceHome,
    profileDir,
    claudeMd: { present: mdRaw !== undefined, sections },
    settings: { present: settingsRaw !== undefined, keys: settingsKeys },
    skills,
    missingPins,
  };
}

/**
 * Write the profile the proposal describes: the composed factory CLAUDE.md (kept
 * sections only), a minimal settings.json, and a copy of each pinned skill.
 */
export async function writeProfile(proposal: SetupProposal): Promise<void> {
  const claudeDir = join(proposal.profileDir, ".claude");
  await mkdir(claudeDir, { recursive: true });
  await writeFile(
    join(claudeDir, "CLAUDE.md"),
    composeFactoryClaudeMd(proposal.claudeMd.sections),
    "utf8",
  );
  await writeFile(
    join(claudeDir, "settings.json"),
    `${JSON.stringify(composeFactorySettings(), null, 2)}\n`,
    "utf8",
  );

  const skillsDir = join(claudeDir, "skills");
  await mkdir(skillsDir, { recursive: true });
  for (const skill of proposal.skills) {
    if (!skill.pin) continue;
    const source = join(proposal.sourceHome, ".claude", "skills", skill.name);
    try {
      await cp(source, join(skillsDir, skill.name), { recursive: true, force: true });
    } catch {
      // a pinned-but-uncopyable skill is reported via missingPins; skip
    }
  }
}

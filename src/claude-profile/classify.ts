/**
 * Pure classification + composition for the ghostrail Claude profile: split a
 * CLAUDE.md into sections, judge which belong in a headless factory run, flag
 * interactive-only settings, and compose the factory CLAUDE.md + settings.
 */

export type Verdict = "keep" | "drop";

export interface Section {
  /** Heading text without the leading `#`s; "(preamble)" for text before the first heading. */
  heading: string;
  /** The section's full text, including its heading line. */
  body: string;
}

export interface ClaudeMdSection extends Section {
  verdict: Verdict;
  /** Why a section was flagged to drop. */
  reason?: string;
}

export interface SettingsKeyReport {
  key: string;
  /** Whether the key is carried into the factory settings (false = interactive-only). */
  carried: boolean;
  reason?: string;
}

/**
 * A family of substrings (matched case-insensitively against a section's
 * heading and body) that makes a section unfit for a factory run, plus the
 * reason printed when it matches.
 */
interface SignalFamily {
  signals: readonly string[];
  /** Completes the sentence "mentions X (...)". */
  reason: string;
}

/**
 * Section signals, in the order they are tried.
 *
 * The first family is about the terminal UI, which simply does not exist in a
 * headless run. The other two are the ones that actually break runs:
 *
 * - A rule that tells the agent to ask, confirm, or wait for approval is
 *   addressed to a person who is not there. A `claude -p` agent handed one has
 *   no way to satisfy it, and its most reasonable move is to stop early and
 *   answer in prose, which reaches the factory as a bare noop.
 * - A rule that tells the agent to branch, commit, push, or open a PR
 *   contradicts the scaffolded factory prompt, which says the factory owns all
 *   of that and the agent must not touch git.
 *
 * Matching is deliberately coarse: a section is kept or dropped whole. A
 * false drop costs the operator a rule they can re-add to the repo's own
 * CLAUDE.md or the factory prompt, and `claude-setup` prints every drop with
 * its reason. A false keep costs a stalled run that is hard to diagnose.
 */
const SIGNAL_FAMILIES: readonly SignalFamily[] = [
  {
    reason: "interactive-only",
    signals: [
      "statusline",
      "status line",
      "keybinding",
      "keyboard shortcut",
      "slash command",
      "/config",
      "/fast",
      " theme",
      "type `!`",
      "type !",
      "interactive session",
      "vs code",
      "vscode",
      "jetbrains",
      "ide extension",
      "editor integration",
    ],
  },
  {
    reason: "waits on a human, who is not present in a headless run",
    signals: [
      "ask the user",
      "ask for permission",
      "ask for explicit",
      "explicit permission",
      "user confirmation",
      "require user",
      "requires approval",
      "user approval",
      "confirm before",
      "confirm first",
      "prompt the user",
      "wait for the user",
      "check in with",
      "explicit ok",
      // Bare, because the narrower phrasings above miss the way these rules are
      // usually written ("needs approval", "confirm the change first").
      "approval",
      "confirm",
    ],
  },
  {
    reason: "the factory owns git, so the agent must not",
    signals: [
      "create a branch",
      "create a new branch",
      "open a pull request",
      "open a pr",
      "gh pr create",
      "push to remote",
      "merge to main",
      "commit after each",
      "before committing",
    ],
  },
];

/** settings.json keys that are interactive-only and are not carried into the profile. */
const INTERACTIVE_SETTINGS_KEYS = new Set([
  "statusLine",
  "theme",
  "keybindings",
  "spinnerTipsEnabled",
  "autoUpdates",
  "editorMode",
  "verbose",
  "preferredNotifChannel",
  "messageIdleNotifThresholdMs",
]);

/**
 * Split a CLAUDE.md into sections at top-level (`#`/`##`) headings. Text before
 * the first heading becomes a `(preamble)` section. Each section's `body`
 * includes its heading line.
 */
export function splitSections(content: string): Section[] {
  const sections: Section[] = [];
  let heading: string | undefined;
  let lines: string[] = [];

  const flush = () => {
    if (heading !== undefined) {
      sections.push({ heading, body: lines.join("\n") });
    } else if (lines.join("\n").trim().length > 0) {
      sections.push({ heading: "(preamble)", body: lines.join("\n") });
    }
  };

  for (const line of content.split("\n")) {
    if (/^#{1,2}\s/.test(line)) {
      flush();
      heading = line.replace(/^#{1,2}\s+/, "").trim();
      lines = [line];
    } else {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * Judge each section keep/drop. A section is dropped when it names a concern
 * that cannot survive a headless run: the terminal UI, a step that waits on a
 * human, or git work the factory owns. Families are tried in order, and the
 * reason names both the matched phrase and why it disqualifies the section.
 */
export function classifyClaudeMdSections(sections: readonly Section[]): ClaudeMdSection[] {
  return sections.map((section) => {
    const hay = `${section.heading}\n${section.body}`.toLowerCase();
    for (const family of SIGNAL_FAMILIES) {
      const signal = family.signals.find((s) => hay.includes(s));
      if (signal !== undefined) {
        return {
          ...section,
          verdict: "drop",
          reason: `mentions "${signal.trim()}" (${family.reason})`,
        };
      }
    }
    return { ...section, verdict: "keep" };
  });
}

/** Report which top-level settings keys are carried into the factory profile. */
export function classifySettingsKeys(settings: Record<string, unknown>): SettingsKeyReport[] {
  return Object.keys(settings).map((key) =>
    INTERACTIVE_SETTINGS_KEYS.has(key)
      ? { key, carried: false, reason: "interactive-only" }
      : { key, carried: true },
  );
}

const FACTORY_HEADER = `# Ghostrail factory profile

This CLAUDE.md is composed by ghostrail for headless factory runs. It is not your
interactive CLAUDE.md: it carries a curated subset of your global rules plus the
target repo's own project CLAUDE.md at run time. Regenerate it with
\`ghostrail claude-setup --write\`.`;

/**
 * Compose the factory CLAUDE.md: a fixed header followed by the bodies of the
 * kept sections, collapsing blank runs.
 */
export function composeFactoryClaudeMd(
  sections: readonly ClaudeMdSection[],
  header: string = FACTORY_HEADER,
): string {
  const kept = sections.filter((s) => s.verdict === "keep").map((s) => s.body.trim());
  return `${[header, ...kept]
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

/** The minimal, headless-safe factory settings.json (hooks land via the declarative block later). */
export function composeFactorySettings(): Record<string, unknown> {
  return { hooks: {} };
}

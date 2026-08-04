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

/** Substrings (case-insensitive) that mark a CLAUDE.md section as interactive-only. */
const INTERACTIVE_SIGNALS = [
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

/** Judge each section keep/drop; a section is dropped if it names an interactive-only concern. */
export function classifyClaudeMdSections(sections: readonly Section[]): ClaudeMdSection[] {
  return sections.map((section) => {
    const hay = `${section.heading}\n${section.body}`.toLowerCase();
    const signal = INTERACTIVE_SIGNALS.find((s) => hay.includes(s));
    return signal === undefined
      ? { ...section, verdict: "keep" }
      : { ...section, verdict: "drop", reason: `mentions "${signal.trim()}" (interactive-only)` };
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

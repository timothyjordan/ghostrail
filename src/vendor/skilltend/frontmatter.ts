// Vendored from timothyjordan/a14y @ 07ef2bbb8593
// (packages/apps/cli/src/skills/frontmatter.ts), Apache-2.0.
//
// This directory is the future `skilltend` package: a white-label engine for
// installing and maintaining ONE agent skill across coding agents. It contains
// no skills of its own and no product name — the caller supplies the skill's
// identity. Keep changes here minimal and mechanical so the eventual extraction
// to a standalone package stays a directory move (see TJ-1464).
// Minimal, zero-dependency reads of the two SKILL.md frontmatter fields the
// installer cares about: the top-level `name` (to tell our own skill apart from
// a foreign file) and the nested `metadata.version` (to surface old -> new on an
// update). The frontmatter shape is fixed and simple, so a focused scan beats
// pulling a YAML parser into the published CLI bundle.

function extractFrontmatter(content: string): string | null {
  // Optional BOM, then a `---` fence, the body, then a closing `---` fence.
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return match?.[1] ?? null;
}

function stripQuotes(value: string): string {
  const t = value.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Top-level `name:` from the frontmatter, or null. */
export function parseSkillName(content: string): string | null {
  const fm = extractFrontmatter(content);
  if (!fm) return null;
  const value = /^name:[ \t]*(.+?)[ \t]*$/m.exec(fm)?.[1];
  return value === undefined ? null : stripQuotes(value);
}

/** `metadata.version` from the frontmatter, or null when absent/unparseable. */
export function parseSkillVersion(content: string): string | null {
  const fm = extractFrontmatter(content);
  if (!fm) return null;
  const lines = fm.split(/\r?\n/);
  let inMetadata = false;
  for (const line of lines) {
    if (/^metadata:[ \t]*$/.test(line)) {
      inMetadata = true;
      continue;
    }
    if (!inMetadata) continue;
    // A non-indented line ends the metadata block.
    if (/^\S/.test(line)) {
      inMetadata = false;
      continue;
    }
    const value = /^[ \t]+version:[ \t]*(.+?)[ \t]*$/.exec(line)?.[1];
    if (value !== undefined) return stripQuotes(value);
  }
  return null;
}

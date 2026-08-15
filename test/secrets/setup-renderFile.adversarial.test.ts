import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, renderFile } from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Oracle source: the `renderFile` section of the secrets-setup spec.
 *
 *   - Begins with a header comment explaining what the file is, that ghostrail
 *     reads it, and that values in it override the ambient environment.
 *   - Then one block per spec, in the given order: the description as a
 *     comment, followed by a commented placeholder line `# KEY=`.
 *   - Every non-blank line is either a comment or a commented placeholder. A
 *     freshly rendered file therefore parses to zero live variables.
 *   - Ends with exactly one trailing newline.
 *   - `renderFile([])` still returns the header, and still ends with one
 *     newline.
 *
 * Nothing here is derived from the implementation.
 */

interface SpecLike {
  key: string;
  description: string;
}

/**
 * A deliberately independent dotenv-ish parser, written from the parsing rules
 * the spec documents for the loader: skip blank lines, skip lines whose first
 * non-space character is `#`, otherwise split on the first `=`. An optional
 * `export ` prefix counts as a live assignment (the spec says the loader honors
 * `export GH_TOKEN=x`).
 *
 * This exists so the "zero live variables" property is checked against the
 * documented format rather than against whatever parser ships in the codebase.
 */
function parseLiveVariables(content: string): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    let key = line.slice(0, eq).trim();
    const exported = /^export\s+/.exec(key);
    if (exported) key = key.slice(exported[0].length).trim();
    if (key === "") continue;
    found.push([key, line.slice(eq + 1)]);
  }
  return found;
}

/** Lines that are not blank (blank = empty or whitespace only). */
function nonBlankLines(content: string): string[] {
  return content.split("\n").filter((line) => line.trim() !== "");
}

/** True when the line, ignoring indentation, is a comment. */
function isCommentLine(line: string): boolean {
  return line.trimStart().startsWith("#");
}

/**
 * Index of the commented placeholder line for `key`: a comment whose entire
 * payload is `KEY=` with no value. Tolerant about the space after `#` so the
 * structural assertions do not double as a formatting assertion; a dedicated
 * test below covers the spec's literal `# KEY=` rendering.
 */
function placeholderIndexes(lines: string[], key: string): number[] {
  const pattern = new RegExp(`^#\\s*${key}=\\s*$`);
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (pattern.test(line.trim())) hits.push(index);
  });
  return hits;
}

const SPECS: SpecLike[] = [
  { key: "GH_TOKEN", description: "GitHub token, from github.com/settings/tokens" },
  { key: "ANTHROPIC_API_KEY", description: "Anthropic API key, from the console" },
  { key: "LINEAR_API_KEY", description: "Linear personal API key" },
];

describe("renderFile (adversarial)", () => {
  it("begins with a header comment before any placeholder block", () => {
    const rendered = renderFile(SPECS);
    const lines = rendered.split("\n");
    const nonBlank = nonBlankLines(rendered);

    expect(nonBlank.length).toBeGreaterThan(0);
    // The very first thing in the file is a comment, not a blank line and not
    // an assignment.
    expect(isCommentLine(at(nonBlank, 0))).toBe(true);
    expect(at(lines, 0).trim()).not.toBe("");

    // The header sits above the first spec block: there is at least one comment
    // line before the first placeholder that is not that spec's description.
    const firstSpec = at(SPECS, 0);
    const firstPlaceholders = placeholderIndexes(lines, firstSpec.key);
    expect(firstPlaceholders[0]).toBeDefined();
    const firstPlaceholder = at(firstPlaceholders, 0);
    const preamble = lines
      .slice(0, firstPlaceholder)
      .filter((line) => line.trim() !== "" && !line.includes(firstSpec.description));
    expect(preamble.length).toBeGreaterThan(0);
    expect(preamble.every(isCommentLine)).toBe(true);
  });

  it("names ghostrail in the header, since the header must say ghostrail reads the file", () => {
    // The spec fixes the header's job, not its wording, so this asserts only
    // that the subject of the sentence is present.
    const header = renderFile([]);
    expect(header.toLowerCase()).toContain("ghostrail");
  });

  it("emits exactly one description + placeholder block per spec", () => {
    const lines = renderFile(SPECS).split("\n");

    for (const spec of SPECS) {
      expect(placeholderIndexes(lines, spec.key)).toHaveLength(1);
      const descriptionLines = lines.filter((line) => line.includes(spec.description));
      expect(descriptionLines).toHaveLength(1);
    }
  });

  it("keeps blocks in the given order, with each description above its own placeholder", () => {
    const lines = renderFile(SPECS).split("\n");

    let previousPlaceholder = -1;
    for (const spec of SPECS) {
      const placeholder = at(placeholderIndexes(lines, spec.key), 0);
      const description = lines.findIndex((line) => line.includes(spec.description));

      expect(placeholder).toBeGreaterThan(previousPlaceholder);
      expect(description).toBeGreaterThan(previousPlaceholder);
      expect(description).toBeLessThan(placeholder);

      previousPlaceholder = placeholder;
    }
  });

  it("preserves a caller order that is not KNOWN_SECRETS order", () => {
    // Guards against an implementation that quietly re-sorts (alphabetically,
    // or back into KNOWN_SECRETS order) instead of honoring "in the given
    // order".
    const reversed = [...SPECS].reverse();
    const lines = renderFile(reversed).split("\n");

    const positions = reversed.map((spec) => at(placeholderIndexes(lines, spec.key), 0));
    const sorted = [...positions].sort((a, b) => a - b);
    expect(positions).toEqual(sorted);
  });

  it("renders one block per spec even when the same key is passed twice", () => {
    // "one block per spec" is per entry, not per distinct key. A de-duplicating
    // implementation drops a block the caller asked for.
    const duplicated: SpecLike[] = [at(SPECS, 0), at(SPECS, 0)];
    const lines = renderFile(duplicated).split("\n");

    expect(placeholderIndexes(lines, at(SPECS, 0).key)).toHaveLength(2);
  });

  it("renders every non-blank line as a comment", () => {
    const rendered = renderFile(SPECS);
    const offenders = nonBlankLines(rendered).filter((line) => !isCommentLine(line));
    expect(offenders).toEqual([]);
  });

  it("parses to zero live variables (the load-bearing property)", () => {
    // The file sits above the ambient environment in precedence, so a single
    // accidentally-live `KEY=` line would blank out a working credential.
    const rendered = renderFile(SPECS);
    expect(parseLiveVariables(rendered)).toEqual([]);
  });

  it("never emits a bare KEY= assignment for any spec key", () => {
    const rendered = renderFile(SPECS);
    for (const spec of SPECS) {
      const live = new RegExp(`^\\s*(export\\s+)?${spec.key}\\s*=`, "m");
      expect(live.test(rendered)).toBe(false);
    }
  });

  it("renders the placeholder in the spec's literal `# KEY=` form", () => {
    // The spec writes the placeholder line out verbatim as `# KEY=`.
    const lines = renderFile(SPECS)
      .split("\n")
      .map((line) => line.trim());
    for (const spec of SPECS) {
      expect(lines).toContain(`# ${spec.key}=`);
    }
  });

  it("gives the placeholder no value, not even a sample one", () => {
    const lines = renderFile(SPECS).split("\n");
    for (const spec of SPECS) {
      const withValue = lines.filter((line) =>
        new RegExp(`^#\\s*${spec.key}=\\s*\\S`).test(line.trim()),
      );
      expect(withValue).toEqual([]);
    }
  });

  it("ends with exactly one trailing newline", () => {
    const rendered = renderFile(SPECS);
    expect(rendered.endsWith("\n")).toBe(true);
    expect(rendered.endsWith("\n\n")).toBe(false);
    // Same claim stated a second way, so a trailing "\n \n" cannot slip past.
    expect(rendered.replace(/\n+$/, "")).toBe(rendered.slice(0, -1));
  });

  it("returns the header and one trailing newline for an empty spec list", () => {
    const rendered = renderFile([]);

    expect(rendered.length).toBeGreaterThan(0);
    const nonBlank = nonBlankLines(rendered);
    expect(nonBlank.length).toBeGreaterThan(0);
    expect(nonBlank.every(isCommentLine)).toBe(true);
    expect(rendered.endsWith("\n")).toBe(true);
    expect(rendered.endsWith("\n\n")).toBe(false);
    expect(parseLiveVariables(rendered)).toEqual([]);
  });

  it("uses the same opening header line whether or not there are specs", () => {
    // "renderFile([]) still returns the header" means the header is not
    // conditional on there being something to place under it.
    const empty = nonBlankLines(renderFile([]));
    const populated = nonBlankLines(renderFile(SPECS));
    expect(empty[0]).toBe(populated[0]);
  });

  it("stays comment-only when a description itself looks like an assignment", () => {
    // A description that reads `TOKEN=abc` must not be emitted as a live line.
    const sneaky: SpecLike[] = [
      { key: "SNEAKY_KEY", description: "Set SNEAKY_KEY=abc123 in your provider console" },
    ];
    const rendered = renderFile(sneaky);

    expect(nonBlankLines(rendered).every(isCommentLine)).toBe(true);
    expect(parseLiveVariables(rendered)).toEqual([]);
  });

  it("stays comment-only and correctly terminated when a description is empty", () => {
    const rendered = renderFile([{ key: "EMPTY_DESC_KEY", description: "" }]);

    expect(nonBlankLines(rendered).every(isCommentLine)).toBe(true);
    expect(parseLiveVariables(rendered)).toEqual([]);
    expect(rendered.endsWith("\n")).toBe(true);
    expect(rendered.endsWith("\n\n")).toBe(false);
    expect(placeholderIndexes(rendered.split("\n"), "EMPTY_DESC_KEY")).toHaveLength(1);
  });

  it("does not confuse a key that is a suffix of another key", () => {
    const overlapping: SpecLike[] = [
      { key: "TOKEN", description: "the short one" },
      { key: "GH_TOKEN", description: "the GitHub one" },
    ];
    const lines = renderFile(overlapping).split("\n");

    expect(placeholderIndexes(lines, "TOKEN")).toHaveLength(1);
    expect(placeholderIndexes(lines, "GH_TOKEN")).toHaveLength(1);
    expect(at(placeholderIndexes(lines, "TOKEN"), 0)).toBeLessThan(
      at(placeholderIndexes(lines, "GH_TOKEN"), 0),
    );
  });

  it("renders every known secret, in KNOWN_SECRETS order, with no live variables", () => {
    const rendered = renderFile(KNOWN_SECRETS);
    const lines = rendered.split("\n");

    expect(KNOWN_SECRETS.length).toBeGreaterThan(0);
    expect(parseLiveVariables(rendered)).toEqual([]);
    expect(nonBlankLines(rendered).every(isCommentLine)).toBe(true);
    expect(rendered.endsWith("\n")).toBe(true);
    expect(rendered.endsWith("\n\n")).toBe(false);

    let previous = -1;
    for (const spec of KNOWN_SECRETS) {
      const hits = placeholderIndexes(lines, spec.key);
      expect(hits).toHaveLength(1);
      expect(at(hits, 0)).toBeGreaterThan(previous);
      expect(rendered).toContain(spec.description);
      previous = at(hits, 0);
    }
  });
});

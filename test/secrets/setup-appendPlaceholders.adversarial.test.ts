import { describe, expect, it } from "vitest";

import { KNOWN_SECRETS, appendPlaceholders, missingSecrets } from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Oracle: the `appendPlaceholders` section of the secrets-setup spec.
 *
 *  - Append-only: "the result always starts with `existing` stripped of
 *    trailing newlines". Only the run of trailing newlines may change.
 *  - Exactly one blank line separates old content from the new block, except
 *    when `existing` is empty or whitespace-only, where there is no separator
 *    and no leading blank line.
 *  - `appendPlaceholders(existing, [])` returns `existing` unchanged.
 *  - Every appended line is a comment, so no live variable is introduced.
 *  - Composition idempotence with `missingSecrets`.
 *
 * The spec does not fix the wording of the "added by secrets-setup" comment, so
 * these tests assert structure (comment-ness, placeholder shape, ordering)
 * rather than exact prose.
 */

/** `existing` with its run of trailing newlines removed, and nothing else. */
function stripTrailingNewlines(text: string): string {
  return text.replace(/\n+$/, "");
}

/** Lines that would define a variable for a dotenv-style loader. */
function liveAssignments(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .filter((line) => /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line));
}

/** The bytes `appendPlaceholders` added after the preserved prefix. */
function appendedRegion(existing: string, result: string): string {
  return result.slice(stripTrailingNewlines(existing).length);
}

const SPEC_A = { key: "ALPHA_TOKEN", description: "Alpha API token from alpha.example/settings" };
const SPEC_B = { key: "BRAVO_KEY", description: "Bravo signing key, ask the platform team" };
const SPEC_C = { key: "CHARLIE_URL", description: "Charlie endpoint override" };

describe("appendPlaceholders: append-only guarantee", () => {
  it("starts with `existing` stripped of trailing newlines, byte for byte", () => {
    const existing = "# header comment\nGH_TOKEN=ghp_live_value\n";
    const result = appendPlaceholders(existing, [SPEC_A]);

    expect(result.startsWith("# header comment\nGH_TOKEN=ghp_live_value")).toBe(true);
    expect(result.startsWith(stripTrailingNewlines(existing))).toBe(true);
  });

  it("preserves trailing spaces on the last line (only NEWLINES may be stripped)", () => {
    // A `trimEnd()`-based implementation passes the naive test and fails here:
    // the spec allows only the run of trailing newlines to change.
    const existing = "GH_TOKEN=ghp_live_value   \n";
    const result = appendPlaceholders(existing, [SPEC_A]);

    expect(result.startsWith("GH_TOKEN=ghp_live_value   ")).toBe(true);
  });

  it("preserves interior whitespace, indentation and blank lines exactly", () => {
    const existing = [
      "# leading note",
      "   INDENTED=1   ",
      "",
      "\tTABBED=2",
      "",
      "",
      "LAST=3",
    ].join("\n");
    const result = appendPlaceholders(existing, [SPEC_A]);

    expect(result.slice(0, existing.length)).toBe(existing);
  });

  it("does not reorder or rewrite existing lines", () => {
    // Deliberately unsorted, mixed live/commented, so a re-sorting or
    // normalizing implementation cannot coincidentally match.
    const existing = ["ZULU=26", "# ALPHA_TOKEN=", "mike=13", "# a prose comment", "BRAVO=2"].join(
      "\n",
    );
    const result = appendPlaceholders(existing, [SPEC_A, SPEC_B]);

    expect(result.slice(0, existing.length)).toBe(existing);
    const preservedLines = result.split("\n").slice(0, existing.split("\n").length);
    expect(preservedLines).toEqual(existing.split("\n"));
  });

  it("leaves an existing live value completely untouched, values and all", () => {
    const gnarly = "TOKEN=abc#def=ghi jkl  ";
    const existing = `# top\n${gnarly}\nOTHER_VALUE='quoted = value'\n`;
    const result = appendPlaceholders(existing, [SPEC_A, SPEC_B]);

    expect(result).toContain(gnarly);
    expect(result).toContain("OTHER_VALUE='quoted = value'");
    expect(result.startsWith(stripTrailingNewlines(existing))).toBe(true);
    expect(liveAssignments(result)).toEqual([gnarly, "OTHER_VALUE='quoted = value'"]);
  });

  it("never uncomments an existing commented placeholder", () => {
    const existing = "# ALPHA_TOKEN=\n#   export BRAVO_KEY=\nLIVE_ONE=1\n";
    const result = appendPlaceholders(existing, [SPEC_C]);

    expect(liveAssignments(result)).toEqual(["LIVE_ONE=1"]);
    expect(result).toContain("# ALPHA_TOKEN=");
    expect(result).toContain("#   export BRAVO_KEY=");
  });

  it("preserves non-ASCII bytes in existing content", () => {
    const existing = "# note: café ✓ \u{1f511}\nGH_TOKEN=ümläut\n";
    const result = appendPlaceholders(existing, [SPEC_A]);

    expect(result.startsWith(stripTrailingNewlines(existing))).toBe(true);
    expect(result).toContain("café ✓ \u{1f511}");
    expect(result).toContain("GH_TOKEN=ümläut");
  });
});

describe("appendPlaceholders: separator", () => {
  it("separates old from new with exactly one blank line", () => {
    const existing = "GH_TOKEN=x\n";
    const result = appendPlaceholders(existing, [SPEC_A]);
    const rest = appendedRegion(existing, result);

    expect(rest.startsWith("\n\n")).toBe(true);
    expect(rest.startsWith("\n\n\n")).toBe(false);
    expect(/^\n\n#/.test(rest)).toBe(true);
  });

  it("adds the separator when existing content has no trailing newline at all", () => {
    const existing = "GH_TOKEN=x";
    const result = appendPlaceholders(existing, [SPEC_A]);

    expect(result.startsWith("GH_TOKEN=x\n\n#")).toBe(true);
    expect(result.startsWith("GH_TOKEN=x\n\n\n")).toBe(false);
  });

  it("does not accumulate blank lines when existing content has many trailing newlines", () => {
    const existing = "GH_TOKEN=x\n\n\n\n\n";
    const result = appendPlaceholders(existing, [SPEC_A]);
    const rest = appendedRegion(existing, result);

    expect(result.startsWith("GH_TOKEN=x\n\n#")).toBe(true);
    expect(/^\n\n#/.test(rest)).toBe(true);
    expect(result).not.toContain("x\n\n\n");
  });

  it("produces the same result no matter how many trailing newlines existed", () => {
    const one = appendPlaceholders("GH_TOKEN=x\n", [SPEC_A]);
    const four = appendPlaceholders("GH_TOKEN=x\n\n\n\n", [SPEC_A]);
    const none = appendPlaceholders("GH_TOKEN=x", [SPEC_A]);

    expect(four).toBe(one);
    expect(none).toBe(one);
  });
});

describe("appendPlaceholders: empty and whitespace-only existing content", () => {
  const blanks: Array<[string, string]> = [
    ["empty string", ""],
    ["single newline", "\n"],
    ["several newlines", "\n\n\n"],
    ["spaces only", "   "],
    ["tabs and spaces with a newline", "\t \n"],
    ["mixed whitespace lines", "  \n\t\n"],
  ];

  for (const [label, existing] of blanks) {
    it(`adds no leading blank line for ${label}`, () => {
      const result = appendPlaceholders(existing, [SPEC_A, SPEC_B]);

      expect(result).toContain("#");
      const head = result.slice(0, result.indexOf("#"));
      // Whatever precedes the first comment may only be whitespace, must not
      // begin with a newline, and must not contain a blank line.
      expect(head.trim()).toBe("");
      expect(head.startsWith("\n")).toBe(false);
      expect(head).not.toContain("\n\n");
    });
  }

  it("starts directly with the appended block when existing is only newlines", () => {
    expect(appendPlaceholders("", [SPEC_A]).startsWith("#")).toBe(true);
    expect(appendPlaceholders("\n", [SPEC_A]).startsWith("#")).toBe(true);
    expect(appendPlaceholders("\n\n\n", [SPEC_A]).startsWith("#")).toBe(true);
    expect(appendPlaceholders("\n\n\n", [SPEC_A])).toBe(appendPlaceholders("", [SPEC_A]));
  });
});

describe("appendPlaceholders: empty spec list", () => {
  const samples: Array<[string, string]> = [
    ["empty", ""],
    ["plain content", "GH_TOKEN=x\n"],
    ["content with many trailing newlines", "GH_TOKEN=x\n\n\n"],
    ["content with no trailing newline", "GH_TOKEN=x"],
    ["whitespace only", "  \n\t\n"],
    ["trailing spaces", "GH_TOKEN=x   \n"],
  ];

  for (const [label, existing] of samples) {
    it(`returns ${label} content unchanged, identical string`, () => {
      // "unchanged" is stronger than "append-only": the trailing newlines must
      // survive too, since nothing was appended.
      expect(appendPlaceholders(existing, [])).toBe(existing);
    });
  }
});

describe("appendPlaceholders: the appended block", () => {
  it("appends only comment lines, introducing no live variable", () => {
    const existing = "LIVE_ONE=1\n";
    const result = appendPlaceholders(existing, [SPEC_A, SPEC_B, SPEC_C]);
    const rest = appendedRegion(existing, result);

    for (const line of rest.split("\n")) {
      if (line.trim() === "") continue;
      expect(line.trimStart().startsWith("#")).toBe(true);
    }
    expect(liveAssignments(rest)).toEqual([]);
    expect(liveAssignments(result)).toEqual(["LIVE_ONE=1"]);
  });

  it("adds no live variable at all when existing content had none", () => {
    const result = appendPlaceholders("# just a header\n", [SPEC_A, SPEC_B]);
    expect(liveAssignments(result)).toEqual([]);
  });

  it("opens the block with a comment noting secrets-setup added it", () => {
    const existing = "LIVE_ONE=1\n";
    const result = appendPlaceholders(existing, [SPEC_A]);
    const rest = appendedRegion(existing, result);
    const firstAppendedLine = at(
      rest.split("\n").filter((line) => line.trim() !== ""),
      0,
    );

    expect(firstAppendedLine.trimStart().startsWith("#")).toBe(true);
    expect(firstAppendedLine.replace(/^\s*#+\s*/, "").length).toBeGreaterThan(0);
    // Structure, not wording: the note names the command that added the block.
    expect(rest).toMatch(/secrets[\s-]?setup/i);
    // The note comes before the first placeholder.
    expect(rest.indexOf(firstAppendedLine)).toBeLessThan(rest.indexOf("ALPHA_TOKEN="));
  });

  it("renders one description comment plus one commented placeholder per spec", () => {
    const existing = "LIVE_ONE=1\n";
    const result = appendPlaceholders(existing, [SPEC_A, SPEC_B, SPEC_C]);
    const rest = appendedRegion(existing, result);

    for (const spec of [SPEC_A, SPEC_B, SPEC_C]) {
      expect(rest).toContain(spec.description);
      const descriptionLine = rest
        .split("\n")
        .find((line) => line.includes(spec.description)) as string;
      expect(descriptionLine.trimStart().startsWith("#")).toBe(true);

      const placeholder = new RegExp(`^\\s*#\\s*${spec.key}=\\s*$`, "m");
      expect(rest).toMatch(placeholder);
    }
  });

  it("keeps the placeholder value empty, so nothing resembling a value appears", () => {
    const rest = appendedRegion("", appendPlaceholders("", [SPEC_A]));
    const placeholderLine = rest
      .split("\n")
      .find((line) => /^\s*#\s*ALPHA_TOKEN=/.test(line)) as string;

    expect(placeholderLine).toBeDefined();
    expect(placeholderLine.split("=").slice(1).join("=").trim()).toBe("");
  });

  it("emits the spec blocks in the given order", () => {
    const forward = appendPlaceholders("LIVE=1\n", [SPEC_A, SPEC_B, SPEC_C]);
    expect(forward.indexOf("ALPHA_TOKEN=")).toBeLessThan(forward.indexOf("BRAVO_KEY="));
    expect(forward.indexOf("BRAVO_KEY=")).toBeLessThan(forward.indexOf("CHARLIE_URL="));

    const reversed = appendPlaceholders("LIVE=1\n", [SPEC_C, SPEC_B, SPEC_A]);
    expect(reversed.indexOf("CHARLIE_URL=")).toBeLessThan(reversed.indexOf("BRAVO_KEY="));
    expect(reversed.indexOf("BRAVO_KEY=")).toBeLessThan(reversed.indexOf("ALPHA_TOKEN="));
  });

  it("ends with a single trailing newline, so a later append starts on a fresh line", () => {
    const result = appendPlaceholders("LIVE=1\n", [SPEC_A]);
    expect(result.endsWith("\n")).toBe(true);
    expect(result.endsWith("\n\n")).toBe(false);
  });
});

describe("appendPlaceholders: composition with missingSecrets", () => {
  it("mentions every key it was given, so missingSecrets sees them next time", () => {
    const result = appendPlaceholders("", KNOWN_SECRETS);
    for (const spec of KNOWN_SECRETS) {
      expect(result).toContain(`${spec.key}=`);
    }
  });

  it("topping up an empty file leaves nothing missing", () => {
    const content = "";
    const result = appendPlaceholders(content, missingSecrets(content));
    expect(missingSecrets(result)).toEqual([]);
  });

  it("topping up a partially filled file leaves nothing missing and keeps the live value", () => {
    const first = at(KNOWN_SECRETS, 0);
    const content = `# my secrets\n${first.key}=already-set-value\n`;
    const result = appendPlaceholders(content, missingSecrets(content));

    expect(missingSecrets(result)).toEqual([]);
    expect(result).toContain(`${first.key}=already-set-value`);
    expect(liveAssignments(result)).toEqual([`${first.key}=already-set-value`]);
  });

  it("topping up a file with unknown keys and prose leaves nothing missing", () => {
    const content = [
      "# remember to set GH_TOKEN before running",
      "UNKNOWN_THING=42",
      "export ANOTHER_UNKNOWN=hello",
      "",
    ].join("\n");
    const result = appendPlaceholders(content, missingSecrets(content));

    expect(missingSecrets(result)).toEqual([]);
    expect(result).toContain("UNKNOWN_THING=42");
    expect(result).toContain("export ANOTHER_UNKNOWN=hello");
  });

  it("running the command twice in a row adds nothing the second time", () => {
    const content = "# my secrets\n";
    const once = appendPlaceholders(content, missingSecrets(content));
    const twice = appendPlaceholders(once, missingSecrets(once));

    expect(missingSecrets(once)).toEqual([]);
    expect(twice).toBe(once);
  });

  it("a third run is still a fixed point and never grows the file", () => {
    let content = "GH_TOKEN=ghp_live\n";
    const seen: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      content = appendPlaceholders(content, missingSecrets(content));
      seen.push(content);
    }
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toBe(seen[0]);
    expect(seen[0]).toContain("GH_TOKEN=ghp_live");
  });
});

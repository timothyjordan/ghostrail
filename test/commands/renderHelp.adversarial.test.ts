import { describe, expect, it } from "vitest";
import { COMMANDS, renderHelp } from "../../src/commands/help.js";

/**
 * Oracle: specs/board-port-and-help.spec.md, sections "COMMANDS" and "renderHelp".
 *
 * The load-bearing claim under test is that the overview is a map, not a manual:
 * it carries the version, a usage line, and one line per command with its
 * summary, and it carries NO per-command option lines, because options moved to
 * the topic pages.
 *
 * Nothing here hardcodes a command name; every expectation is derived from
 * COMMANDS so the tests cannot drift from the real command set.
 */

/** Option lines that are blank carry no text, so containment is meaningless for them. */
function meaningfulOptions(options: readonly string[]): string[] {
  return options.map((line) => line.trim()).filter((line) => line.length > 0);
}

describe("COMMANDS invariants", () => {
  it("has at least one command, so the overview is not an empty map", () => {
    expect(Array.isArray(COMMANDS) || typeof COMMANDS === "object").toBe(true);
    expect(COMMANDS.length).toBeGreaterThan(0);
  });

  it("gives every command a non-empty name", () => {
    for (const command of COMMANDS) {
      expect(typeof command.name).toBe("string");
      expect(command.name.length).toBeGreaterThan(0);
      expect(command.name.trim()).toBe(command.name);
    }
  });

  it("gives every command a unique name", () => {
    const names = COMMANDS.map((command) => command.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps every summary on a single line", () => {
    for (const command of COMMANDS) {
      expect(typeof command.summary).toBe("string");
      expect(command.summary).not.toContain("\n");
      expect(command.summary).not.toContain("\r");
    }
  });

  it("gives every command a non-empty detail", () => {
    for (const command of COMMANDS) {
      expect(typeof command.detail).toBe("string");
      expect(command.detail.trim().length).toBeGreaterThan(0);
    }
  });

  it("gives every command an options array", () => {
    for (const command of COMMANDS) {
      expect(Array.isArray(command.options)).toBe(true);
      for (const line of command.options) {
        expect(typeof line).toBe("string");
      }
    }
  });
});

describe("renderHelp", () => {
  it("returns a non-empty string", () => {
    const out = renderHelp();
    expect(typeof out).toBe("string");
    expect(out.trim().length).toBeGreaterThan(0);
  });

  it("contains a version line", () => {
    const out = renderHelp();
    // The spec requires "the version line" without fixing its wording, so the
    // oracle is the presence of a version number on some line.
    const versionLine = out.split("\n").find((line) => /\d+\.\d+\.\d+/.test(line));
    expect(versionLine, `no version line in:\n${out}`).toBeTruthy();
  });

  it("contains a usage line", () => {
    const out = renderHelp();
    const usageLine = out.split("\n").find((line) => /usage/i.test(line));
    expect(usageLine, `no usage line in:\n${out}`).toBeTruthy();
  });

  it("names every command", () => {
    const out = renderHelp();
    for (const command of COMMANDS) {
      expect(out, `missing command name "${command.name}"`).toContain(command.name);
    }
  });

  it("shows every command summary", () => {
    const out = renderHelp();
    for (const command of COMMANDS) {
      const summary = command.summary.trim();
      if (summary.length === 0) continue;
      expect(out, `missing summary for "${command.name}"`).toContain(summary);
    }
  });

  it("puts each command's name and summary on the same line", () => {
    const lines = renderHelp().split("\n");
    for (const command of COMMANDS) {
      const summary = command.summary.trim();
      const listLine = lines.find(
        (line) => line.includes(command.name) && (summary.length === 0 || line.includes(summary)),
      );
      expect(
        listLine,
        `no single line carries both name and summary for "${command.name}"`,
      ).toBeTruthy();
    }
  });

  it("contains no per-command option line", () => {
    const out = renderHelp();
    for (const command of COMMANDS) {
      for (const option of meaningfulOptions(command.options)) {
        expect(
          out,
          `overview leaked option line "${option}" from command "${command.name}"`,
        ).not.toContain(option);
      }
    }
  });

  it("contains no options heading at all", () => {
    const lines = renderHelp().split("\n");
    const heading = lines.find((line) => /^\s*options\b:?\s*$/i.test(line));
    expect(heading, `overview has an options heading: "${heading}"`).toBe(undefined);
  });

  it("names the `ghostrail help <command>` form", () => {
    const out = renderHelp();
    expect(out, `overview never mentions the per-topic help form:\n${out}`).toMatch(
      /ghostrail\s+help\s+<command>/,
    );
  });

  it("ends without a trailing newline", () => {
    const out = renderHelp();
    expect(out.endsWith("\n")).toBe(false);
    expect(out.endsWith("\r")).toBe(false);
  });

  it("is deterministic across repeated calls", () => {
    expect(renderHelp()).toBe(renderHelp());
    expect(renderHelp()).toBe(renderHelp());
  });

  it("does not mutate COMMANDS when rendering", () => {
    const before = JSON.stringify(COMMANDS);
    renderHelp();
    renderHelp();
    expect(JSON.stringify(COMMANDS)).toBe(before);
  });
});

import { describe, expect, it } from "vitest";
import { COMMANDS, renderCommandHelp } from "../../src/commands/help.js";

/**
 * Oracle: specs/board-port-and-help.spec.md, sections "COMMANDS" and
 * "renderCommandHelp".
 *
 * The topic page for a known command carries its detail, its usage line, and
 * each of its option lines. A command with no options omits the section rather
 * than printing an empty heading. An unknown name (including the empty string,
 * and including a real name in the wrong case) is `undefined`, never a throw.
 *
 * Every expectation is derived from COMMANDS; no command name is hardcoded.
 */

function meaningfulOptions(options: readonly string[]): string[] {
  return options.map((line) => line.trim()).filter((line) => line.length > 0);
}

const NAMES = COMMANDS.map((command) => command.name);
const commandsWithoutOptions = COMMANDS.filter(
  (command) => meaningfulOptions(command.options).length === 0,
);
const itWithoutOptions = (commandsWithoutOptions.length > 0 ? it : it.skip) as typeof it;

/** Names that cannot collide with a real command, whatever the command set is. */
function notACommand(candidate: string): boolean {
  return !NAMES.includes(candidate);
}

describe("COMMANDS invariants", () => {
  it("has at least one command", () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
  });

  it("gives every command a non-empty name", () => {
    for (const command of COMMANDS) {
      expect(typeof command.name).toBe("string");
      expect(command.name.length).toBeGreaterThan(0);
    }
  });

  it("gives every command a unique name", () => {
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });

  it("keeps every summary on a single line", () => {
    for (const command of COMMANDS) {
      expect(command.summary).not.toContain("\n");
      expect(command.summary).not.toContain("\r");
    }
  });

  it("gives every command a non-empty detail", () => {
    for (const command of COMMANDS) {
      expect(command.detail.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("renderCommandHelp: known commands", () => {
  it("returns a non-empty string for every command name", () => {
    for (const command of COMMANDS) {
      const page = renderCommandHelp(command.name);
      expect(typeof page, `no page for "${command.name}"`).toBe("string");
      expect((page as string).trim().length).toBeGreaterThan(0);
    }
  });

  it("contains the command's detail", () => {
    for (const command of COMMANDS) {
      const page = renderCommandHelp(command.name) as string;
      expect(page, `page for "${command.name}" is missing its detail`).toContain(
        command.detail.trim(),
      );
    }
  });

  it("contains the command's usage line", () => {
    for (const command of COMMANDS) {
      const usage = command.usage.trim();
      if (usage.length === 0) continue;
      const page = renderCommandHelp(command.name) as string;
      expect(page, `page for "${command.name}" is missing its usage`).toContain(usage);
    }
  });

  it("contains every one of the command's option lines", () => {
    for (const command of COMMANDS) {
      const page = renderCommandHelp(command.name) as string;
      for (const option of meaningfulOptions(command.options)) {
        expect(page, `page for "${command.name}" is missing option line "${option}"`).toContain(
          option,
        );
      }
    }
  });

  it("is deterministic for a given name", () => {
    for (const command of COMMANDS) {
      expect(renderCommandHelp(command.name)).toBe(renderCommandHelp(command.name));
    }
  });
});

describe("renderCommandHelp: a command with no options", () => {
  itWithoutOptions("prints no options heading", () => {
    for (const command of commandsWithoutOptions) {
      const page = renderCommandHelp(command.name) as string;
      const heading = page.split("\n").find((line) => /^\s*options\b:?\s*$/i.test(line));
      expect(heading, `page for "${command.name}" has an empty options heading: "${heading}"`).toBe(
        undefined,
      );
    }
  });

  itWithoutOptions('does not use the word "Options" at all', () => {
    for (const command of commandsWithoutOptions) {
      const page = renderCommandHelp(command.name) as string;
      expect(
        page,
        `page for "${command.name}" mentions "Options" but the command has none`,
      ).not.toMatch(/\bOptions\b/);
    }
  });
});

describe("renderCommandHelp: unknown names", () => {
  it("returns undefined for the empty string", () => {
    expect(renderCommandHelp("")).toBeUndefined();
  });

  it("returns undefined for names that are not commands", () => {
    const candidates = [
      "definitely-not-a-ghostrail-command",
      "helpp",
      "xyzzy",
      "--help",
      "-h",
      "0",
      "null",
      "undefined",
      "[object Object]",
      "*",
      ".",
      "..",
      "/",
      "\\",
      "commands",
    ].filter(notACommand);
    for (const candidate of candidates) {
      expect(renderCommandHelp(candidate), `expected undefined for "${candidate}"`).toBeUndefined();
    }
  });

  it("returns undefined for object prototype keys that are not commands", () => {
    const candidates = [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ].filter(notACommand);
    for (const candidate of candidates) {
      expect(
        renderCommandHelp(candidate),
        `expected undefined for prototype key "${candidate}"`,
      ).toBeUndefined();
    }
  });

  it("is exact about case: an uppercased command name is not a command", () => {
    for (const name of NAMES) {
      const upper = name.toUpperCase();
      if (upper === name || NAMES.includes(upper)) continue;
      expect(
        renderCommandHelp(upper),
        `"${upper}" resolved to a page, but lookup is exact`,
      ).toBeUndefined();
    }
  });

  it("is exact about case: a capitalized command name is not a command", () => {
    for (const name of NAMES) {
      const capitalized = name.charAt(0).toUpperCase() + name.slice(1);
      if (capitalized === name || NAMES.includes(capitalized)) continue;
      expect(
        renderCommandHelp(capitalized),
        `"${capitalized}" resolved to a page, but lookup is exact`,
      ).toBeUndefined();
    }
  });

  it("is exact about surrounding whitespace", () => {
    for (const name of NAMES) {
      for (const padded of [` ${name}`, `${name} `, ` ${name} `, `\t${name}`, `${name}\n`]) {
        if (NAMES.includes(padded)) continue;
        expect(
          renderCommandHelp(padded),
          `"${JSON.stringify(padded)}" resolved to a page, but lookup is exact`,
        ).toBeUndefined();
      }
    }
  });

  it("does not resolve a prefix or a suffix of a real command name", () => {
    for (const name of NAMES) {
      const variants = [`${name}x`, `x${name}`, `${name}${name}`];
      if (name.length > 1) variants.push(name.slice(0, -1));
      for (const variant of variants.filter(notACommand)) {
        expect(
          renderCommandHelp(variant),
          `"${variant}" resolved to a page but is not a command`,
        ).toBeUndefined();
      }
    }
  });
});

describe("renderCommandHelp: never throws", () => {
  it("tolerates hostile string input", () => {
    const inputs = [
      "",
      " ",
      "\n",
      "\r\n",
      "\t\t",
      "\u3000", // ideographic space
      "\uFFFD", // replacement character
      "\u{1F600}", // astral plane
      "\uFF57\uFF41\uFF54\uFF43\uFF48", // fullwidth letters
      "\u0130", // dotted capital I, uppercases asymmetrically
      "\u00DF", // sharp s, uppercases to two characters
      "x".repeat(10_000),
      "%s%s%s",
      "${name}",
      "<script>alert(1)</script>",
      "../../etc/passwd",
      "a b",
    ];
    for (const input of inputs) {
      expect(() => renderCommandHelp(input), `threw on ${JSON.stringify(input)}`).not.toThrow();
      const result = renderCommandHelp(input);
      expect(
        result === undefined || typeof result === "string",
        `unexpected return type for ${JSON.stringify(input)}`,
      ).toBe(true);
    }
  });

  it("does not mutate COMMANDS when rendering", () => {
    const before = JSON.stringify(COMMANDS);
    for (const name of NAMES) renderCommandHelp(name);
    renderCommandHelp("not-a-command-at-all");
    expect(JSON.stringify(COMMANDS)).toBe(before);
  });
});

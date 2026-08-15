import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { COMMANDS, renderCommandHelp } from "../../src/commands/help.js";

/**
 * Oracle: specs/board-port-and-help.spec.md, sections "COMMANDS" and
 * "renderCommandHelp".
 *
 * Properties quantified over the real command set and over arbitrary strings.
 * The generators draw command names from COMMANDS, so nothing is hardcoded.
 */

function meaningfulOptions(options: readonly string[]): string[] {
  return options.map((line) => line.trim()).filter((line) => line.length > 0);
}

const NAMES = COMMANDS.map((command) => command.name);
const commandArb = () => fc.constantFrom(...COMMANDS);

const commandsWithOptions = COMMANDS.filter(
  (command) => meaningfulOptions(command.options).length > 0,
);
const itWithOptions = (commandsWithOptions.length > 0 ? it : it.skip) as typeof it;

const commandsWithoutOptions = COMMANDS.filter(
  (command) => meaningfulOptions(command.options).length === 0,
);
const itWithoutOptions = (commandsWithoutOptions.length > 0 ? it : it.skip) as typeof it;

/** Arbitrary strings, including non-ASCII, that are not command names. */
const unknownNameArb = () =>
  fc
    .oneof(fc.string(), fc.string({ unit: "binary" }), fc.string({ maxLength: 3 }))
    .filter((candidate) => !NAMES.includes(candidate));

describe("COMMANDS invariants (property)", () => {
  it("is non-empty, so the properties below are not vacuous", () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
  });

  it("gives every entry a non-empty unique name, single-line summary, non-empty detail", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        expect(command.name.length).toBeGreaterThan(0);
        expect(NAMES.filter((name) => name === command.name).length).toBe(1);
        expect(command.summary).not.toContain("\n");
        expect(command.summary).not.toContain("\r");
        expect(command.detail.trim().length).toBeGreaterThan(0);
      }),
    );
  });
});

describe("renderCommandHelp (property): known commands", () => {
  it("returns a string containing the command's detail and usage", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        const page = renderCommandHelp(command.name);
        expect(typeof page).toBe("string");
        expect(page as string).toContain(command.detail.trim());
        const usage = command.usage.trim();
        if (usage.length > 0) {
          expect(page as string).toContain(usage);
        }
      }),
    );
  });

  itWithOptions("returns a string containing every one of the command's option lines", () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom(...commandsWithOptions)
          .chain((command) =>
            fc.tuple(fc.constant(command), fc.constantFrom(...meaningfulOptions(command.options))),
          ),
        ([command, option]) => {
          const page = renderCommandHelp(command.name) as string;
          expect(page, `page for "${command.name}" is missing "${option}"`).toContain(option);
        },
      ),
    );
  });

  itWithoutOptions("omits the options section for a command with no options", () => {
    fc.assert(
      fc.property(fc.constantFrom(...commandsWithoutOptions), (command) => {
        const page = renderCommandHelp(command.name) as string;
        const heading = page.split("\n").find((line) => /^\s*options\b:?\s*$/i.test(line));
        expect(heading).toBe(undefined);
        expect(page).not.toMatch(/\bOptions\b/);
      }),
    );
  });

  it("is deterministic: repeated lookups of the same name are identical", () => {
    fc.assert(
      fc.property(commandArb(), fc.integer({ min: 2, max: 10 }), (command, calls) => {
        const pages = Array.from({ length: calls }, () => renderCommandHelp(command.name));
        expect(new Set(pages).size).toBe(1);
      }),
    );
  });
});

describe("renderCommandHelp (property): unknown names", () => {
  it("returns undefined for any string that is not a command name", () => {
    fc.assert(
      fc.property(unknownNameArb(), (candidate) => {
        expect(
          renderCommandHelp(candidate),
          `expected undefined for ${JSON.stringify(candidate)}`,
        ).toBeUndefined();
      }),
      { numRuns: 500 },
    );
  });

  it("returns undefined for a command name in the wrong case", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        const upper = command.name.toUpperCase();
        fc.pre(upper !== command.name && !NAMES.includes(upper));
        expect(renderCommandHelp(upper)).toBeUndefined();
      }),
    );
  });

  it("returns undefined for a command name with padding, since lookup is exact", () => {
    fc.assert(
      fc.property(
        commandArb(),
        fc.constantFrom(" ", "\t", "\n", "  "),
        fc.boolean(),
        (command, pad, before) => {
          const padded = before ? `${pad}${command.name}` : `${command.name}${pad}`;
          fc.pre(!NAMES.includes(padded));
          expect(renderCommandHelp(padded)).toBeUndefined();
        },
      ),
    );
  });

  it("never throws, whatever string it is given", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.string({ unit: "binary" }), fc.constantFrom(...NAMES)),
        (candidate) => {
          let result: string | undefined;
          expect(() => {
            result = renderCommandHelp(candidate);
          }).not.toThrow();
          expect(result === undefined || typeof result === "string").toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });
});

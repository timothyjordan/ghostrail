import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { COMMANDS, renderHelp } from "../../src/commands/help.js";

/**
 * Oracle: specs/board-port-and-help.spec.md, sections "COMMANDS" and "renderHelp".
 *
 * Properties quantified over the real command set. Nothing is hardcoded: the
 * generators draw from COMMANDS itself, so adding or renaming a command keeps
 * the invariants meaningful.
 */

const commandArb = () => fc.constantFrom(...COMMANDS);

function meaningfulOptions(options: readonly string[]): string[] {
  return options.map((line) => line.trim()).filter((line) => line.length > 0);
}

const commandsWithOptions = COMMANDS.filter(
  (command) => meaningfulOptions(command.options).length > 0,
);
const itWithOptions = (commandsWithOptions.length > 0 ? it : it.skip) as typeof it;

describe("COMMANDS invariants (property)", () => {
  it("is non-empty, so the properties below are not vacuous", () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
  });

  it("gives every entry a non-empty name, single-line summary, non-empty detail", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        expect(command.name.length).toBeGreaterThan(0);
        expect(command.summary).not.toContain("\n");
        expect(command.summary).not.toContain("\r");
        expect(command.detail.trim().length).toBeGreaterThan(0);
      }),
    );
  });

  it("gives every entry a name that appears exactly once in COMMANDS", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        const matches = COMMANDS.filter((other) => other.name === command.name);
        expect(matches.length).toBe(1);
      }),
    );
  });
});

describe("renderHelp (property)", () => {
  it("names every command it is given", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        expect(renderHelp()).toContain(command.name);
      }),
    );
  });

  it("shows every command's summary", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        const summary = command.summary.trim();
        fc.pre(summary.length > 0);
        expect(renderHelp()).toContain(summary);
      }),
    );
  });

  it("pairs each name with its summary on one line", () => {
    fc.assert(
      fc.property(commandArb(), (command) => {
        const summary = command.summary.trim();
        const lines = renderHelp().split("\n");
        const listLine = lines.find(
          (line) => line.includes(command.name) && (summary.length === 0 || line.includes(summary)),
        );
        expect(listLine).toBeTruthy();
      }),
    );
  });

  itWithOptions("never leaks any command's option lines into the overview", () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom(...commandsWithOptions)
          .chain((command) =>
            fc.tuple(fc.constant(command), fc.constantFrom(...meaningfulOptions(command.options))),
          ),
        ([command, option]) => {
          expect(renderHelp(), `overview leaked "${option}" from "${command.name}"`).not.toContain(
            option,
          );
        },
      ),
    );
  });

  it("holds the shape invariants on every call: version, usage, help form, no trailing newline", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 25 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          const out = renderHelp();
          expect(out.split("\n").some((line) => /\d+\.\d+\.\d+/.test(line))).toBe(true);
          expect(out.split("\n").some((line) => /usage/i.test(line))).toBe(true);
          expect(out).toMatch(/ghostrail\s+help\s+<command>/);
          expect(out.endsWith("\n")).toBe(false);
        }
      }),
    );
  });

  it("is deterministic: any number of calls produce identical output", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20 }), (calls) => {
        const outputs = Array.from({ length: calls }, () => renderHelp());
        expect(new Set(outputs).size).toBe(1);
      }),
    );
  });
});

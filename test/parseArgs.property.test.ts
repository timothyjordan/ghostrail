import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ParsedCommand, parseArgs } from "../src/args.js";

// Recognized token vocabulary, derived ONLY from the spec.
const VERSION_TOKENS = ["--version", "-v", "version"] as const;
const HELP_TOKENS = ["--help", "-h", "help"] as const;
const RECOGNIZED = [...VERSION_TOKENS, ...HELP_TOKENS] as const;

const isVersionToken = (t: string): boolean => (VERSION_TOKENS as readonly string[]).includes(t);
const isHelpToken = (t: string): boolean => (HELP_TOKENS as readonly string[]).includes(t);
const isRecognized = (t: string): boolean => (RECOGNIZED as readonly string[]).includes(t);

/**
 * Reference oracle derived from the spec text (NOT from the implementation):
 * - Empty input -> help.
 * - Otherwise scan left-to-right for the first recognized token; its category
 *   (version or help) decides the command. Left-most recognized token wins.
 * - If no token is recognized (input non-empty), unknown with raw = input[0].
 */
function oracle(argv: readonly string[]): ParsedCommand {
  if (argv.length === 0) return { command: "help" };
  for (const token of argv) {
    if (isVersionToken(token)) return { command: "version" };
    if (isHelpToken(token)) return { command: "help" };
  }
  const first = argv[0];
  // argv non-empty here, so first is defined.
  return { command: "unknown", raw: first as string };
}

// An arbitrary that samples recognized tokens AND arbitrary strings, so that
// version / help / unknown cases are all exercised.
const tokenArb: fc.Arbitrary<string> = fc.oneof(fc.constantFrom(...RECOGNIZED), fc.string());

// Arbitrary strings that are guaranteed NOT to be recognized tokens.
const unrecognizedArb: fc.Arbitrary<string> = fc.string().filter((s) => !isRecognized(s));

const RUN_CONFIG = { numRuns: 500, seed: 424242 } as const;

describe("parseArgs (property-based)", () => {
  it("totality: never throws and command is one of the allowed variants", () => {
    fc.assert(
      fc.property(fc.array(tokenArb), (argv) => {
        const result = parseArgs(argv);
        expect(["version", "help", "unknown"]).toContain(result.command);
      }),
      RUN_CONFIG,
    );
  });

  it("does not mutate its argument (deep-equal to a pre-call snapshot)", () => {
    fc.assert(
      fc.property(fc.array(tokenArb), (argv) => {
        const snapshot = argv.map((s) => s);
        parseArgs(argv);
        expect(argv).toEqual(snapshot);
      }),
      RUN_CONFIG,
    );
  });

  it("empty input yields help", () => {
    expect(parseArgs([])).toEqual({ command: "help" });
  });

  it("arrays of only-unrecognized tokens yield unknown with raw = input[0]", () => {
    fc.assert(
      fc.property(fc.array(unrecognizedArb, { minLength: 1 }), (argv) => {
        const result = parseArgs(argv);
        expect(result).toEqual({ command: "unknown", raw: argv[0] });
      }),
      RUN_CONFIG,
    );
  });

  it("left-most recognized token wins (matches reference oracle for all inputs)", () => {
    fc.assert(
      fc.property(fc.array(tokenArb), (argv) => {
        expect(parseArgs(argv)).toEqual(oracle(argv));
      }),
      RUN_CONFIG,
    );
  });

  it("prepending only-unrecognized tokens before a recognized token does not change the command", () => {
    fc.assert(
      fc.property(
        fc.array(unrecognizedArb),
        fc.constantFrom(...RECOGNIZED),
        fc.array(tokenArb),
        (prefix, recognized, suffix) => {
          const base = [recognized, ...suffix];
          const prepended = [...prefix, recognized, ...suffix];
          // The first recognized token is unchanged by an unrecognized prefix.
          expect(parseArgs(prepended)).toEqual(parseArgs(base));
        },
      ),
      RUN_CONFIG,
    );
  });
});

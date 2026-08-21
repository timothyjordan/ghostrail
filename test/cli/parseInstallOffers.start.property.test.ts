import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseInstallOffers } from "../../src/cli/prompt.js";

/**
 * Property tests derived from the spec for `ghostrail install` offers (TJ-1546).
 *
 * The spec states, for each of three independent pairs:
 *   `--image`   sets image   true, `--no-image`   sets it false and wins whatever the order
 *   `--secrets` sets secrets true, `--no-secrets` sets it false and wins whatever the order
 *   `--start`   sets start   true, `--no-start`   sets it false and wins whatever the order
 * and an absent pair stays `undefined` ("no preference stated").
 *
 * Everything below follows from those sentences alone.
 */

type Field = "image" | "secrets" | "start";

const PAIRS: ReadonlyArray<{ field: Field; positive: string; negative: string }> = [
  { field: "image", positive: "--image", negative: "--no-image" },
  { field: "secrets", positive: "--secrets", negative: "--no-secrets" },
  { field: "start", positive: "--start", negative: "--no-start" },
];

const FIELDS: readonly Field[] = ["image", "secrets", "start"];

const ALL_FLAGS: readonly string[] = PAIRS.flatMap((p) => [p.positive, p.negative]);

const isFlag = (arg: string): boolean => ALL_FLAGS.includes(arg);

/** Any argv token, flag or not. */
const anyArg = fc.oneof(
  { arbitrary: fc.constantFrom(...ALL_FLAGS), weight: 3 },
  { arbitrary: fc.string(), weight: 1 },
);

/** Argv tokens that are definitely none of the six flags. */
const noiseArg = fc.string().filter((s) => !isFlag(s));

/** A few whole-result shapes that mix all three states across the three pairs. */
const COMBINATIONS: ReadonlyArray<ReadonlyArray<boolean | undefined>> = [
  [true, false, undefined],
  [undefined, true, false],
  [false, undefined, true],
  [true, true, false],
  [false, false, false],
  [undefined, undefined, undefined],
];

const argv = fc.array(anyArg, { maxLength: 24 });
const noiseArgv = fc.array(noiseArg, { maxLength: 12 });

/**
 * The spec's rule, written out: the negative wins if present, otherwise the
 * positive, otherwise no preference was stated.
 */
function expectedField(args: readonly string[], field: Field): boolean | undefined {
  const pair = PAIRS.find((p) => p.field === field);
  if (pair === undefined) throw new Error(`no flag pair for ${field}`);
  if (args.includes(pair.negative)) return false;
  if (args.includes(pair.positive)) return true;
  return undefined;
}

/** Drop every token at a random position of `donor` into `host`, keeping host's order. */
function interleave(
  host: readonly string[],
  donor: readonly string[],
  picks: readonly number[],
): string[] {
  const out = [...host];
  donor.forEach((token, i) => {
    const at = out.length === 0 ? 0 : (picks[i] ?? 0) % (out.length + 1);
    out.splice(at, 0, token);
  });
  return out;
}

describe("parseInstallOffers: totality", () => {
  it("never throws for any array of strings", () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 50 }), (args) => {
        expect(() => parseInstallOffers(args)).not.toThrow();
      }),
    );
  });

  it("never throws for argv built mostly out of the flags themselves", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(() => parseInstallOffers(args)).not.toThrow();
      }),
    );
  });

  it("always returns each field as exactly true, false or undefined", () => {
    fc.assert(
      fc.property(argv, (args) => {
        const result = parseInstallOffers(args);
        for (const field of FIELDS) {
          expect([true, false, undefined]).toContain(result[field]);
        }
      }),
    );
  });

  it("always returns exactly the three declared fields", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(Object.keys(parseInstallOffers(args)).sort()).toEqual(["image", "secrets", "start"]);
      }),
    );
  });
});

describe("parseInstallOffers: determinism", () => {
  it("gives the same answer when called twice on the same argv", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(parseInstallOffers(args)).toEqual(parseInstallOffers(args));
      }),
    );
  });

  it("gives the same answer for an equal but distinct argv array", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(parseInstallOffers([...args])).toEqual(parseInstallOffers(args));
      }),
    );
  });

  it("leaves the argv it was given unchanged", () => {
    fc.assert(
      fc.property(argv, (args) => {
        const before = [...args];
        parseInstallOffers(args);
        expect(args).toEqual(before);
      }),
    );
  });
});

describe("parseInstallOffers: the spec rule, on every input", () => {
  it("reads every field as negative-wins, then positive, then no preference", () => {
    fc.assert(
      fc.property(argv, (args) => {
        const result = parseInstallOffers(args);
        for (const field of FIELDS) {
          expect(result[field]).toBe(expectedField(args, field));
        }
      }),
    );
  });
});

describe("parseInstallOffers: the negative wins whatever the order", () => {
  for (const { field, positive, negative } of PAIRS) {
    it(`reads ${field} as false whenever ${negative} appears, however ${positive} is interleaved`, () => {
      fc.assert(
        fc.property(
          fc.array(fc.constantFrom(positive, negative), { minLength: 1, maxLength: 12 }),
          noiseArgv,
          fc.array(fc.nat(), { maxLength: 12 }),
          (pairFlags, noise, picks) => {
            fc.pre(pairFlags.includes(negative));
            const args = interleave(noise, pairFlags, picks);
            expect(parseInstallOffers(args)[field]).toBe(false);
          },
        ),
      );
    });

    it(`reads ${field} as true only when ${positive} appears and ${negative} never does`, () => {
      fc.assert(
        fc.property(
          fc.array(fc.constant(positive), { minLength: 1, maxLength: 12 }),
          noiseArgv,
          fc.array(fc.nat(), { maxLength: 12 }),
          (pairFlags, noise, picks) => {
            const args = interleave(noise, pairFlags, picks);
            expect(parseInstallOffers(args)[field]).toBe(true);
          },
        ),
      );
    });

    it(`leaves ${field} undefined when neither ${positive} nor ${negative} appears`, () => {
      const otherFlags = ALL_FLAGS.filter((f) => f !== positive && f !== negative);
      fc.assert(
        fc.property(
          fc.array(fc.oneof(fc.constantFrom(...otherFlags), noiseArg), { maxLength: 20 }),
          (args) => {
            expect(parseInstallOffers(args)[field]).toBeUndefined();
          },
        ),
      );
    });
  }
});

describe("parseInstallOffers: unrelated arguments are inert", () => {
  it("gives the same answer after unrelated arguments are added anywhere", () => {
    fc.assert(
      fc.property(argv, noiseArgv, fc.array(fc.nat(), { maxLength: 12 }), (args, noise, picks) => {
        expect(parseInstallOffers(interleave(args, noise, picks))).toEqual(
          parseInstallOffers(args),
        );
      }),
    );
  });

  it("gives the same answer after every unrelated argument is removed", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(parseInstallOffers(args.filter(isFlag))).toEqual(parseInstallOffers(args));
      }),
    );
  });
});

describe("parseInstallOffers: order does not matter", () => {
  it("gives the same answer for any permutation of the same argv", () => {
    fc.assert(
      fc.property(
        argv.chain((args) =>
          fc.tuple(
            fc.constant(args),
            fc.shuffledSubarray(args, { minLength: args.length, maxLength: args.length }),
          ),
        ),
        ([args, shuffled]) => {
          expect(parseInstallOffers(shuffled)).toEqual(parseInstallOffers(args));
        },
      ),
    );
  });

  it("gives the same answer for the reversed argv", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(parseInstallOffers([...args].reverse())).toEqual(parseInstallOffers(args));
      }),
    );
  });

  it("gives the same answer when duplicate flags are collapsed", () => {
    fc.assert(
      fc.property(argv, (args) => {
        expect(parseInstallOffers([...new Set(args)])).toEqual(parseInstallOffers(args));
      }),
    );
  });
});

describe("parseInstallOffers: the three pairs are independent", () => {
  for (const { field, positive, negative } of PAIRS) {
    const foreignFlags = ALL_FLAGS.filter((f) => f !== positive && f !== negative);

    it(`reads ${field} the same whether or not the other pairs' flags are present`, () => {
      fc.assert(
        fc.property(argv, (args) => {
          const withoutForeign = args.filter((a) => !foreignFlags.includes(a));
          expect(parseInstallOffers(withoutForeign)[field]).toBe(parseInstallOffers(args)[field]);
        }),
      );
    });

    it(`does not change ${field} when other pairs' flags are added`, () => {
      fc.assert(
        fc.property(
          argv,
          fc.array(fc.constantFrom(...foreignFlags), { maxLength: 8 }),
          fc.array(fc.nat(), { maxLength: 8 }),
          (args, foreign, picks) => {
            expect(parseInstallOffers(interleave(args, foreign, picks))[field]).toBe(
              parseInstallOffers(args)[field],
            );
          },
        ),
      );
    });
  }

  it("answers each field from its own pair only, so the three combine freely", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...COMBINATIONS),
        fc.array(fc.nat(), { maxLength: 8 }),
        (wanted: ReadonlyArray<boolean | undefined>, picks) => {
          const tokens: string[] = [];
          PAIRS.forEach((pair, i) => {
            if (wanted[i] === true) tokens.push(pair.positive);
            if (wanted[i] === false) tokens.push(pair.negative, pair.positive);
          });
          const args = interleave([], tokens, picks);
          const result = parseInstallOffers(args);
          expect([result.image, result.secrets, result.start]).toEqual(wanted);
        },
      ),
    );
  });
});

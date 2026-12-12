import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DEFAULT_FACTORY_IMAGE, parseImageFlags } from "../../src/image/build.js";
import { at } from "../support/at.js";

/**
 * Property tests derived from the spec for `parseImageFlags`:
 *
 *  - `--tag <value>` / `-t <value>` set the tag.
 *  - With no tag flag, `tag` is DEFAULT_FACTORY_IMAGE.
 *  - A value-less flag, or an empty-string value, is ignored.
 *  - Unknown tokens are ignored.
 *  - The last valid occurrence wins.
 *
 * The default tag is never written as a literal; it comes from the export.
 */

const TAG_FLAGS = ["--tag", "-t"] as const;

const isTagFlag = (token: string): boolean => (TAG_FLAGS as readonly string[]).includes(token);

/** A tag flag, either spelling. */
const arbFlag = fc.constantFrom(...TAG_FLAGS);

/**
 * Non-empty tag values, deliberately including shapes that stress a parser:
 * spaces, colons, slashes, leading dashes, and flag lookalikes.
 */
const arbValue: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.string({ minLength: 1 }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "a b",
      "  leading and trailing  ",
      "ghostrail:local",
      "registry.example.com:5000/team/img:1.2.3",
      "team name/image name:tag with spaces",
      "-t",
      "--tag",
      "--not-a-flag",
      "-",
      "--",
      ":",
      "/",
      "..",
      "tag\nwith\nnewlines",
      "tag\twith\ttabs",
      "ünïcödé:tág",
    ),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.constantFrom("", "-", "--", "/", "./"),
        fc.string({ minLength: 1 }),
        fc.constantFrom("", ":latest", "/sub", " spaced"),
      )
      .map(([prefix, body, suffix]) => `${prefix}${body}${suffix}`)
      .filter((s) => s.length > 0),
  },
);

/** Tokens that are not tag or cache flags: pure noise the parser must ignore. */
const arbNoiseToken: fc.Arbitrary<string> = fc
  .oneof(
    { weight: 3, arbitrary: fc.string() },
    {
      weight: 2,
      arbitrary: fc.constantFrom(
        "",
        "build",
        "image",
        "--no-cache",
        "--platform",
        "linux/amd64",
        "--tags",
        "-T",
        "-tag",
        "--tag=inline",
        "-t=inline",
        "tag",
        "--",
        "-",
        "  ",
      ),
    },
  )
  .filter((token) => !isTagFlag(token) && token !== "--cached");

const arbNoise = fc.array(arbNoiseToken, { maxLength: 8 });

/** Arbitrary argv, including tag flags, values and noise in any order. */
const arbArgv = fc.array(
  fc.oneof(
    { weight: 1, arbitrary: arbFlag },
    { weight: 3, arbitrary: arbNoiseToken },
    { weight: 2, arbitrary: arbValue },
  ),
  { maxLength: 12 },
);

/** Splice `items` into `into` at a random position, returning a new array. */
const interleave = (
  base: readonly string[],
  extras: readonly string[],
  index: number,
): string[] => {
  const at = base.length === 0 ? 0 : index % (base.length + 1);
  return [...base.slice(0, at), ...extras, ...base.slice(at)];
};

describe("parseImageFlags (properties)", () => {
  it("always yields a non-empty string tag, whatever the argv", () => {
    fc.assert(
      fc.property(arbArgv, (argv) => {
        const result = parseImageFlags(argv);
        expect(typeof result.tag).toBe("string");
        expect(result.tag.length).toBeGreaterThan(0);
      }),
    );
  });

  it("yields the default for any argv containing no tag or cache flag", () => {
    fc.assert(
      fc.property(arbNoise, (noise) => {
        expect(parseImageFlags(noise)).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
      }),
    );
  });

  it("sets cached: true whenever --cached appears outside a tag value", () => {
    fc.assert(
      fc.property(arbNoise, arbNoise, (before, after) => {
        expect(parseImageFlags([...before, "--cached", ...after])).toEqual({
          tag: DEFAULT_FACTORY_IMAGE,
          cached: true,
        });
      }),
    );
  });

  it("yields exactly the value for `['--tag', value]` with any non-empty value", () => {
    fc.assert(
      fc.property(arbValue, (value) => {
        expect(parseImageFlags(["--tag", value]).tag).toBe(value);
      }),
    );
  });

  it("yields exactly the value for `['-t', value]` with any non-empty value", () => {
    fc.assert(
      fc.property(arbValue, (value) => {
        expect(parseImageFlags(["-t", value]).tag).toBe(value);
      }),
    );
  });

  it("yields the value for a valid pair no matter what noise surrounds it", () => {
    fc.assert(
      fc.property(arbFlag, arbValue, arbNoise, arbNoise, (flag, value, before, after) => {
        expect(parseImageFlags([...before, flag, value, ...after]).tag).toBe(value);
      }),
    );
  });

  it("is unchanged by appending unrelated tokens", () => {
    fc.assert(
      fc.property(arbFlag, arbValue, arbNoise, (flag, value, noise) => {
        const base = [flag, value];
        expect(parseImageFlags([...base, ...noise])).toEqual(parseImageFlags(base));
      }),
    );
  });

  it("is unchanged by appending unrelated tokens to any argv not ending in a tag flag", () => {
    fc.assert(
      fc.property(arbArgv, arbNoise, (base, noise) => {
        // A dangling trailing flag would be given a value by the appended
        // tokens, which is a real change, not a violation. Exclude it.
        fc.pre(base.length === 0 || !isTagFlag(at(base, base.length - 1)));
        expect(parseImageFlags([...base, ...noise])).toEqual(parseImageFlags(base));
      }),
    );
  });

  it("is unchanged by prepending unrelated tokens", () => {
    fc.assert(
      fc.property(arbArgv, arbNoise, (base, noise) => {
        expect(parseImageFlags([...noise, ...base])).toEqual(parseImageFlags(base));
      }),
    );
  });

  it("takes the last value for any sequence of valid pairs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbFlag, arbValue), { minLength: 1, maxLength: 6 }),
        (pairs) => {
          const argv = pairs.flat();
          const last = at(pairs, pairs.length - 1)[1];
          expect(parseImageFlags(argv).tag).toBe(last);
        },
      ),
    );
  });

  it("takes the last value for valid pairs with noise interleaved between them", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbFlag, arbValue, arbNoise), {
          minLength: 1,
          maxLength: 5,
        }),
        arbNoise,
        (pairs, lead) => {
          const argv = [
            ...lead,
            ...pairs.flatMap(([flag, value, noise]) => [flag, value, ...noise]),
          ];
          const last = at(pairs, pairs.length - 1)[1];
          expect(parseImageFlags(argv).tag).toBe(last);
        },
      ),
    );
  });

  it("ignores a trailing value-less flag, keeping the last valid occurrence", () => {
    fc.assert(
      fc.property(arbFlag, arbValue, arbFlag, (flag, value, dangling) => {
        expect(parseImageFlags([flag, value, dangling]).tag).toBe(value);
      }),
    );
  });

  it("ignores a trailing empty value, keeping the last valid occurrence", () => {
    fc.assert(
      fc.property(arbFlag, arbValue, arbFlag, (flag, value, later) => {
        expect(parseImageFlags([flag, value, later, ""]).tag).toBe(value);
      }),
    );
  });

  it("yields the default when every occurrence is value-less or empty", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbFlag, fc.constantFrom("", null)), {
          minLength: 1,
          maxLength: 5,
        }),
        (occurrences) => {
          const argv = occurrences.flatMap(([flag, value]) =>
            value === null ? [flag] : [flag, value],
          );
          // A value-less flag mid-array consumes the next token, which may be
          // a following flag; only assert on the all-empty-valued form plus a
          // single trailing dangling flag, which is unambiguous.
          fc.pre(
            occurrences.every(([, value], index) =>
              value === null ? index === occurrences.length - 1 : true,
            ),
          );
          expect(parseImageFlags(argv)).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
        },
      ),
    );
  });

  it("never mutates the argv it is given", () => {
    fc.assert(
      fc.property(arbArgv, (argv) => {
        const snapshot = [...argv];
        parseImageFlags(argv);
        expect(argv).toEqual(snapshot);
      }),
    );
  });

  it("never mutates a frozen argv (no in-place writes at all)", () => {
    fc.assert(
      fc.property(arbArgv, (argv) => {
        const frozen: readonly string[] = Object.freeze([...argv]);
        expect(() => parseImageFlags(frozen)).not.toThrow();
      }),
    );
  });

  it("is pure: the same argv always gives an equal result", () => {
    fc.assert(
      fc.property(arbArgv, (argv) => {
        expect(parseImageFlags(argv)).toEqual(parseImageFlags([...argv]));
      }),
    );
  });

  it("returns a fresh object, so mutating one result cannot affect another", () => {
    fc.assert(
      fc.property(arbArgv, (argv) => {
        const first = parseImageFlags(argv);
        const expected = first.tag;
        first.tag = "clobbered-by-caller";
        expect(parseImageFlags(argv).tag).toBe(expected);
      }),
    );
  });

  it("is insensitive to where unrelated tokens are spliced in around a valid pair", () => {
    fc.assert(
      fc.property(arbFlag, arbValue, arbNoise, fc.nat(), (flag, value, noise, position) => {
        const base = [flag, value];
        // Splicing noise strictly before or after the pair, never between
        // the flag and its value.
        const at = position % 2 === 0 ? 0 : base.length;
        expect(parseImageFlags(interleave(base, noise, at)).tag).toBe(value);
      }),
    );
  });
});

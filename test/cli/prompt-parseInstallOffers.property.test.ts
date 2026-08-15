import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseInstallOffers } from "../../src/cli/prompt.js";

/**
 * Oracle: the spec for `parseInstallOffers`.
 *
 *   - `--image` sets `image` true; `--no-image` sets it false.
 *   - `--secrets` sets `secrets` true; `--no-secrets` sets it false.
 *   - A field left unset by any flag is `undefined` ("no preference stated"),
 *     which is a different state from `false` (an explicit refusal).
 *   - A negative flag wins over a positive one regardless of order.
 *   - Unknown tokens are ignored, including the skill flags `install` forwards.
 *
 * Every "unset" assertion uses `toBeUndefined()` rather than a falsy check,
 * because `false` would satisfy a falsy check and silently erase the
 * ask-vs-refuse distinction the type exists to carry.
 */

const IMAGE_ON = "--image";
const IMAGE_OFF = "--no-image";
const SECRETS_ON = "--secrets";
const SECRETS_OFF = "--no-secrets";

const REAL_FLAGS = new Set([IMAGE_ON, IMAGE_OFF, SECRETS_ON, SECRETS_OFF]);

/** Flags `install` forwards to the skill install, plus values they carry. */
const SKILL_TOKENS = [
  "--project",
  "--force",
  "--link",
  "--check",
  "--agent",
  "claude",
  "./factory",
  "/srv/no-image/secrets",
];

/** Tokens that look like an offer flag but are not one. */
const NEAR_MISSES = [
  "--images",
  "--no-images",
  "--secret",
  "--no-secret",
  "--imag",
  "--secretss",
  "-image",
  "image",
  "no-image",
  "--noimage",
  "--nosecrets",
  "--no_image",
];

/** Any token that is not one of the four real offer flags. */
const noiseToken = fc
  .oneof(fc.constantFrom(...SKILL_TOKENS, ...NEAR_MISSES), fc.string())
  .filter((token) => !REAL_FLAGS.has(token));

/** Any token at all, biased towards the real flags so cases are interesting. */
const anyToken = fc.oneof(
  fc.constantFrom(IMAGE_ON, IMAGE_OFF, SECRETS_ON, SECRETS_OFF),
  noiseToken,
);

const argvArb = fc.array(anyToken, { maxLength: 12 });

/** Tokens that say nothing about the image offer. */
const nonImageToken = fc.oneof(fc.constantFrom(SECRETS_ON, SECRETS_OFF), noiseToken);

/** Tokens that say nothing about the secrets offer. */
const nonSecretsToken = fc.oneof(fc.constantFrom(IMAGE_ON, IMAGE_OFF), noiseToken);

const positionsArb = (minLength: number, maxLength: number) =>
  fc.array(fc.nat({ max: 64 }), { minLength, maxLength });

function insertAt(argv: readonly string[], position: number, token: string): string[] {
  const out = [...argv];
  out.splice(position % (out.length + 1), 0, token);
  return out;
}

function insertAll(argv: readonly string[], positions: readonly number[], token: string): string[] {
  return positions.reduce<string[]>((acc, position) => insertAt(acc, position, token), [...argv]);
}

/** The spec restated as a model: the negative wins, then the positive, else unset. */
function expected(argv: readonly string[], on: string, off: string): boolean | undefined {
  if (argv.includes(off)) return false;
  if (argv.includes(on)) return true;
  return undefined;
}

describe("parseInstallOffers: the result is always one of three states", () => {
  it("gives each field exactly true, false, or undefined", () => {
    fc.assert(
      fc.property(argvArb, (argv) => {
        const offers = parseInstallOffers(argv);

        expect([true, false, undefined]).toContain(offers.image);
        expect([true, false, undefined]).toContain(offers.secrets);
      }),
    );
  });

  it("matches the spec model for both fields on any argv", () => {
    fc.assert(
      fc.property(argvArb, (argv) => {
        const offers = parseInstallOffers(argv);

        expect(offers.image).toStrictEqual(expected(argv, IMAGE_ON, IMAGE_OFF));
        expect(offers.secrets).toStrictEqual(expected(argv, SECRETS_ON, SECRETS_OFF));
      }),
    );
  });
});

describe("parseInstallOffers: absence means undefined, never false", () => {
  it("leaves image undefined when neither image flag appears, whatever the noise", () => {
    fc.assert(
      fc.property(fc.array(nonImageToken, { maxLength: 14 }), (argv) => {
        const offers = parseInstallOffers(argv);

        expect(offers.image).toBeUndefined();
        expect(offers.image).not.toBe(false);
      }),
    );
  });

  it("leaves secrets undefined when neither secrets flag appears, whatever the noise", () => {
    fc.assert(
      fc.property(fc.array(nonSecretsToken, { maxLength: 14 }), (argv) => {
        const offers = parseInstallOffers(argv);

        expect(offers.secrets).toBeUndefined();
        expect(offers.secrets).not.toBe(false);
      }),
    );
  });

  it("leaves both undefined when argv holds only unknown tokens", () => {
    fc.assert(
      fc.property(fc.array(noiseToken, { maxLength: 14 }), (argv) => {
        const offers = parseInstallOffers(argv);

        expect(offers.image).toBeUndefined();
        expect(offers.secrets).toBeUndefined();
      }),
    );
  });
});

describe("parseInstallOffers: a negative flag always wins", () => {
  it("returns image false whenever --no-image appears, at any count or position", () => {
    fc.assert(
      fc.property(argvArb, positionsArb(1, 4), (base, positions) => {
        const argv = insertAll(base, positions, IMAGE_OFF);

        expect(parseInstallOffers(argv).image).toBe(false);
      }),
    );
  });

  it("returns image false even when --image is present many times too", () => {
    fc.assert(
      fc.property(argvArb, positionsArb(1, 4), positionsArb(1, 4), (base, positives, negatives) => {
        const argv = insertAll(insertAll(base, positives, IMAGE_ON), negatives, IMAGE_OFF);

        expect(parseInstallOffers(argv).image).toBe(false);
      }),
    );
  });

  it("returns secrets false whenever --no-secrets appears, at any count or position", () => {
    fc.assert(
      fc.property(argvArb, positionsArb(1, 4), (base, positions) => {
        const argv = insertAll(base, positions, SECRETS_OFF);

        expect(parseInstallOffers(argv).secrets).toBe(false);
      }),
    );
  });

  it("returns secrets false even when --secrets is present many times too", () => {
    fc.assert(
      fc.property(argvArb, positionsArb(1, 4), positionsArb(1, 4), (base, positives, negatives) => {
        const argv = insertAll(insertAll(base, positives, SECRETS_ON), negatives, SECRETS_OFF);

        expect(parseInstallOffers(argv).secrets).toBe(false);
      }),
    );
  });
});

describe("parseInstallOffers: a lone positive flag means true", () => {
  it("returns image true when --image appears and --no-image does not", () => {
    fc.assert(
      fc.property(
        fc.array(nonImageToken, { maxLength: 12 }),
        positionsArb(1, 4),
        (base, positions) => {
          const argv = insertAll(base, positions, IMAGE_ON);

          expect(parseInstallOffers(argv).image).toBe(true);
        },
      ),
    );
  });

  it("returns secrets true when --secrets appears and --no-secrets does not", () => {
    fc.assert(
      fc.property(
        fc.array(nonSecretsToken, { maxLength: 12 }),
        positionsArb(1, 4),
        (base, positions) => {
          const argv = insertAll(base, positions, SECRETS_ON);

          expect(parseInstallOffers(argv).secrets).toBe(true);
        },
      ),
    );
  });
});

describe("parseInstallOffers: unrelated tokens never move a field", () => {
  it("keeps image unchanged when a token unrelated to image is inserted anywhere", () => {
    fc.assert(
      fc.property(argvArb, nonImageToken, fc.nat({ max: 64 }), (base, token, position) => {
        const before = parseInstallOffers(base).image;
        const after = parseInstallOffers(insertAt(base, position, token)).image;

        expect(after).toStrictEqual(before);
      }),
    );
  });

  it("keeps secrets unchanged when a token unrelated to secrets is inserted anywhere", () => {
    fc.assert(
      fc.property(argvArb, nonSecretsToken, fc.nat({ max: 64 }), (base, token, position) => {
        const before = parseInstallOffers(base).secrets;
        const after = parseInstallOffers(insertAt(base, position, token)).secrets;

        expect(after).toStrictEqual(before);
      }),
    );
  });

  it("keeps both fields unchanged when unknown tokens are inserted anywhere", () => {
    fc.assert(
      fc.property(argvArb, noiseToken, fc.nat({ max: 64 }), (base, token, position) => {
        const before = parseInstallOffers(base);
        const after = parseInstallOffers(insertAt(base, position, token));

        expect(after.image).toStrictEqual(before.image);
        expect(after.secrets).toStrictEqual(before.secrets);
      }),
    );
  });
});

describe("parseInstallOffers: order and repetition do not matter", () => {
  it("returns the same result for any permutation of the same argv", () => {
    fc.assert(
      fc.property(argvArb, fc.array(fc.nat({ max: 1000 }), { maxLength: 12 }), (argv, keys) => {
        const permuted = argv
          .map((token, index) => ({ token, key: keys[index] ?? index }))
          .sort((a, b) => a.key - b.key)
          .map((entry) => entry.token);

        const first = parseInstallOffers(argv);
        const second = parseInstallOffers(permuted);

        expect(second.image).toStrictEqual(first.image);
        expect(second.secrets).toStrictEqual(first.secrets);
      }),
    );
  });

  it("is deterministic across repeated calls", () => {
    fc.assert(
      fc.property(argvArb, (argv) => {
        const first = parseInstallOffers(argv);
        const second = parseInstallOffers(argv);

        expect(second.image).toStrictEqual(first.image);
        expect(second.secrets).toStrictEqual(first.secrets);
        expect(second).not.toBe(first);
      }),
    );
  });
});

describe("parseInstallOffers: the caller's argv is left alone", () => {
  it("never mutates the array it was given", () => {
    fc.assert(
      fc.property(argvArb, (argv) => {
        const before = [...argv];

        parseInstallOffers(argv);

        expect(argv).toEqual(before);
      }),
    );
  });

  it("accepts a frozen argv without throwing", () => {
    fc.assert(
      fc.property(argvArb, (argv) => {
        const frozen = Object.freeze([...argv]);

        expect(() => parseInstallOffers(frozen)).not.toThrow();
      }),
    );
  });
});

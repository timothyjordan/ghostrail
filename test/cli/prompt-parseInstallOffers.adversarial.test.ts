import { describe, expect, it } from "vitest";

import { type InstallOffers, parseInstallOffers } from "../../src/cli/prompt.js";

/**
 * Oracle: the spec for `parseInstallOffers` in
 * "Spec: image build + install offers (src/image/build.ts, src/cli/prompt.ts)".
 *
 * The contract, verbatim in substance:
 *   - `--image` sets `image` true; `--no-image` sets it false.
 *   - `--secrets` sets `secrets` true; `--no-secrets` sets it false.
 *   - A field left unset by any flag is `undefined`, meaning "ask when we can".
 *     `undefined` is meaningfully different from `false`: `false` is an explicit
 *     refusal, `undefined` is "no preference stated".
 *   - A negative flag wins over a positive one regardless of order.
 *   - Unknown tokens are ignored, and the skill flags `install` forwards must
 *     not be misread as offers.
 *
 * Because `undefined` and `false` are distinct states with different downstream
 * behavior (ask vs. skip), every "unset" assertion below is an explicit
 * `toBeUndefined()`. A falsy check would pass for both and hide exactly the bug
 * this design exists to prevent.
 */

/** The skill flags `install` forwards, per the spec's last bullet. */
const SKILL_FLAGS: string[] = ["--project", "--force", "--link", "--check", "--agent"];

function offersOf(argv: readonly string[]): InstallOffers {
  return parseInstallOffers(argv);
}

describe("parseInstallOffers: no flags means no preference", () => {
  it("returns undefined for both fields on empty argv", () => {
    const offers = offersOf([]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("returns undefined, not false, when nothing was stated", () => {
    const offers = offersOf([]);

    // The distinction the whole type exists for: "not stated" is not "refused".
    expect(offers.image).not.toBe(false);
    expect(offers.secrets).not.toBe(false);
    expect(Object.is(offers.image, undefined)).toBe(true);
    expect(Object.is(offers.secrets, undefined)).toBe(true);
  });

  it("declares both offer fields, even when neither was stated", () => {
    const offers = offersOf([]);

    expect(Object.prototype.hasOwnProperty.call(offers, "image")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(offers, "secrets")).toBe(true);
  });
});

describe("parseInstallOffers: the image offer", () => {
  it("sets image true for --image", () => {
    expect(offersOf(["--image"]).image).toBe(true);
  });

  it("sets image false for --no-image", () => {
    expect(offersOf(["--no-image"]).image).toBe(false);
  });

  it("leaves secrets undefined when only --image is given", () => {
    expect(offersOf(["--image"]).secrets).toBeUndefined();
  });

  it("leaves secrets undefined when only --no-image is given", () => {
    expect(offersOf(["--no-image"]).secrets).toBeUndefined();
  });

  it("keeps image true when --image is repeated", () => {
    expect(offersOf(["--image", "--image", "--image"]).image).toBe(true);
  });

  it("keeps image false when --no-image is repeated", () => {
    expect(offersOf(["--no-image", "--no-image"]).image).toBe(false);
  });
});

describe("parseInstallOffers: the secrets offer", () => {
  it("sets secrets true for --secrets", () => {
    expect(offersOf(["--secrets"]).secrets).toBe(true);
  });

  it("sets secrets false for --no-secrets", () => {
    expect(offersOf(["--no-secrets"]).secrets).toBe(false);
  });

  it("leaves image undefined when only --secrets is given", () => {
    expect(offersOf(["--secrets"]).image).toBeUndefined();
  });

  it("leaves image undefined when only --no-secrets is given", () => {
    expect(offersOf(["--no-secrets"]).image).toBeUndefined();
  });

  it("keeps secrets true when --secrets is repeated", () => {
    expect(offersOf(["--secrets", "--secrets"]).secrets).toBe(true);
  });

  it("keeps secrets false when --no-secrets is repeated", () => {
    expect(offersOf(["--no-secrets", "--no-secrets"]).secrets).toBe(false);
  });
});

describe("parseInstallOffers: the two offers are independent", () => {
  it("reads --image with --no-secrets as true and false", () => {
    const offers = offersOf(["--image", "--no-secrets"]);

    expect(offers.image).toBe(true);
    expect(offers.secrets).toBe(false);
  });

  it("reads --no-image with --secrets as false and true", () => {
    const offers = offersOf(["--no-image", "--secrets"]);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(true);
  });

  it("reads both positives as true and true", () => {
    const offers = offersOf(["--image", "--secrets"]);

    expect(offers.image).toBe(true);
    expect(offers.secrets).toBe(true);
  });

  it("reads both negatives as false and false", () => {
    const offers = offersOf(["--no-image", "--no-secrets"]);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(false);
  });
});

describe("parseInstallOffers: the negative wins regardless of order", () => {
  it("resolves --image then --no-image to false", () => {
    expect(offersOf(["--image", "--no-image"]).image).toBe(false);
  });

  it("resolves --no-image then --image to false", () => {
    expect(offersOf(["--no-image", "--image"]).image).toBe(false);
  });

  it("resolves --secrets then --no-secrets to false", () => {
    expect(offersOf(["--secrets", "--no-secrets"]).secrets).toBe(false);
  });

  it("resolves --no-secrets then --secrets to false", () => {
    expect(offersOf(["--no-secrets", "--secrets"]).secrets).toBe(false);
  });

  it("keeps the negative when positives outnumber it and surround it", () => {
    const offers = offersOf([
      "--image",
      "--image",
      "--no-image",
      "--image",
      "--secrets",
      "--secrets",
      "--no-secrets",
      "--secrets",
    ]);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(false);
  });

  it("keeps the negative when it is buried far from the positive", () => {
    const argv = [
      "--image",
      "--project",
      "./factory",
      "--force",
      "--link",
      "--check",
      "--agent",
      "claude",
      "--no-image",
    ];

    expect(offersOf(argv).image).toBe(false);
  });

  it("resolves all four flags at once with both negatives winning", () => {
    const offers = offersOf(["--image", "--secrets", "--no-image", "--no-secrets"]);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(false);
  });
});

describe("parseInstallOffers: unknown tokens are ignored", () => {
  it("ignores positionals, unrelated flags, and short flags", () => {
    const offers = offersOf(["build", "--verbose", "-x", "", "   ", "42"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("ignores noise around a real flag without disturbing it", () => {
    const offers = offersOf(["build", "-x", "--image", "trailing", "--verbose"]);

    expect(offers.image).toBe(true);
    expect(offers.secrets).toBeUndefined();
  });

  it("ignores an empty-string token", () => {
    const offers = offersOf([""]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });
});

describe("parseInstallOffers: forwarded skill flags are not offers", () => {
  it("reads a full skill-flag argv as no preference on either offer", () => {
    const offers = offersOf([...SKILL_FLAGS, "claude"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it.each(SKILL_FLAGS)("leaves both offers unstated for %s alone", (flag) => {
    const offers = offersOf([flag]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("does not read an --agent value named image as the image offer", () => {
    const offers = offersOf(["--agent", "image"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("does not read an --agent value named secrets as the secrets offer", () => {
    const offers = offersOf(["--agent", "secrets"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("does not read a --project path mentioning image as the image offer", () => {
    const offers = offersOf(["--project", "/srv/no-image/secrets"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("reads a real offer flag mixed into the forwarded skill flags", () => {
    const offers = offersOf(["--project", "./p", "--no-secrets", "--force"]);

    expect(offers.secrets).toBe(false);
    expect(offers.image).toBeUndefined();
  });
});

describe("parseInstallOffers: near-miss tokens do not match", () => {
  it.each(["--images", "--secret", "--no-images", "--no-secret", "--imag", "--secretss"])(
    "leaves both offers unstated for the near miss %s",
    (token) => {
      const offers = offersOf([token]);

      expect(offers.image).toBeUndefined();
      expect(offers.secrets).toBeUndefined();
    },
  );

  it.each(["-image", "image", "no-image", "--noimage", "--no_image", "---image"])(
    "does not treat %s as the image flag",
    (token) => {
      expect(offersOf([token]).image).toBeUndefined();
    },
  );

  it.each(["-secrets", "secrets", "no-secrets", "--nosecrets", "--no_secrets"])(
    "does not treat %s as the secrets flag",
    (token) => {
      expect(offersOf([token]).secrets).toBeUndefined();
    },
  );

  it("does not let a near-miss negative refuse the offer", () => {
    // `--no-images` is an unknown token, so it must not turn into an explicit
    // refusal; the field stays "no preference stated".
    const offers = offersOf(["--no-images", "--no-secret"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });

  it("does not let a near miss cancel a real positive", () => {
    const offers = offersOf(["--images", "--image", "--secret", "--secrets"]);

    expect(offers.image).toBe(true);
    expect(offers.secrets).toBe(true);
  });

  it("does not let a near miss cancel a real negative", () => {
    const offers = offersOf(["--no-images", "--no-image", "--no-secret", "--no-secrets"]);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(false);
  });

  it("treats an --image=true style token as unknown, since only --image is defined", () => {
    const offers = offersOf(["--image=true", "--secrets=false"]);

    expect(offers.image).toBeUndefined();
    expect(offers.secrets).toBeUndefined();
  });
});

describe("parseInstallOffers: input handling", () => {
  it("does not mutate the argv it was given", () => {
    const argv = ["--image", "--no-image", "--project", "./p", "--secrets"];
    const before = [...argv];

    offersOf(argv);

    expect(argv).toEqual(before);
  });

  it("accepts a frozen argv without throwing", () => {
    const argv = Object.freeze(["--no-image", "--secrets"]);

    const offers = offersOf(argv);

    expect(offers.image).toBe(false);
    expect(offers.secrets).toBe(true);
  });

  it("returns a fresh result per call, so callers cannot bleed into each other", () => {
    const first = offersOf(["--image"]);
    const second = offersOf([]);

    expect(first).not.toBe(second);
    expect(first.image).toBe(true);
    expect(second.image).toBeUndefined();
  });

  it("is deterministic for the same argv", () => {
    const argv = ["--no-image", "--secrets", "--force"];

    expect(offersOf(argv)).toEqual(offersOf(argv));
  });
});

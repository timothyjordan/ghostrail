import { describe, expect, it } from "vitest";

import { parseInstallOffers } from "../../src/cli/prompt.js";

/**
 * Oracle: the spec for `ghostrail install` offers (TJ-1546) plus the declared
 * public surface.
 *
 * The load-bearing claims:
 *   - `--image` / `--secrets` / `--start` set their field to `true`.
 *   - `--no-image` / `--no-secrets` / `--no-start` set their field to `false`,
 *     and the negative wins over the positive *whatever the order*.
 *   - An absent pair stays `undefined`, meaning "no preference stated".
 *   - The three pairs are named individually, so each one governs its own field.
 *
 * Nothing below asserts anything the spec does not state. Where the spec is
 * genuinely silent the case is `it.skip`ped with a note.
 */

const NONE = { image: undefined, secrets: undefined, start: undefined };

describe("parseInstallOffers: one pair at a time", () => {
  describe("image", () => {
    it("sets image true for --image", () => {
      expect(parseInstallOffers(["--image"])).toEqual({ ...NONE, image: true });
    });

    it("sets image false for --no-image", () => {
      expect(parseInstallOffers(["--no-image"])).toEqual({ ...NONE, image: false });
    });

    it("lets the negative win when --image comes first", () => {
      expect(parseInstallOffers(["--image", "--no-image"])).toEqual({ ...NONE, image: false });
    });

    it("lets the negative win when --no-image comes first", () => {
      expect(parseInstallOffers(["--no-image", "--image"])).toEqual({ ...NONE, image: false });
    });

    it("leaves image undefined when neither flag is present", () => {
      expect(parseInstallOffers(["--secrets", "--start"])).toEqual({
        image: undefined,
        secrets: true,
        start: true,
      });
    });
  });

  describe("secrets", () => {
    it("sets secrets true for --secrets", () => {
      expect(parseInstallOffers(["--secrets"])).toEqual({ ...NONE, secrets: true });
    });

    it("sets secrets false for --no-secrets", () => {
      expect(parseInstallOffers(["--no-secrets"])).toEqual({ ...NONE, secrets: false });
    });

    it("lets the negative win when --secrets comes first", () => {
      expect(parseInstallOffers(["--secrets", "--no-secrets"])).toEqual({
        ...NONE,
        secrets: false,
      });
    });

    it("lets the negative win when --no-secrets comes first", () => {
      expect(parseInstallOffers(["--no-secrets", "--secrets"])).toEqual({
        ...NONE,
        secrets: false,
      });
    });

    it("leaves secrets undefined when neither flag is present", () => {
      expect(parseInstallOffers(["--image", "--start"])).toEqual({
        image: true,
        secrets: undefined,
        start: true,
      });
    });
  });

  describe("start", () => {
    it("sets start true for --start", () => {
      expect(parseInstallOffers(["--start"])).toEqual({ ...NONE, start: true });
    });

    it("sets start false for --no-start", () => {
      expect(parseInstallOffers(["--no-start"])).toEqual({ ...NONE, start: false });
    });

    it("lets the negative win when --start comes first", () => {
      expect(parseInstallOffers(["--start", "--no-start"])).toEqual({ ...NONE, start: false });
    });

    it("lets the negative win when --no-start comes first", () => {
      expect(parseInstallOffers(["--no-start", "--start"])).toEqual({ ...NONE, start: false });
    });

    it("leaves start undefined when neither flag is present", () => {
      expect(parseInstallOffers(["--image", "--secrets"])).toEqual({
        image: true,
        secrets: true,
        start: undefined,
      });
    });
  });
});

describe("parseInstallOffers: all three pairs together", () => {
  it("reads three positives", () => {
    expect(parseInstallOffers(["--image", "--secrets", "--start"])).toEqual({
      image: true,
      secrets: true,
      start: true,
    });
  });

  it("reads three negatives", () => {
    expect(parseInstallOffers(["--no-image", "--no-secrets", "--no-start"])).toEqual({
      image: false,
      secrets: false,
      start: false,
    });
  });

  it("reads a mix of positives and negatives", () => {
    expect(parseInstallOffers(["--image", "--no-secrets", "--start"])).toEqual({
      image: true,
      secrets: false,
      start: true,
    });
  });

  it("reads the opposite mix", () => {
    expect(parseInstallOffers(["--no-image", "--secrets", "--no-start"])).toEqual({
      image: false,
      secrets: true,
      start: false,
    });
  });

  it("lets every negative win when all six flags are present", () => {
    expect(
      parseInstallOffers([
        "--image",
        "--no-image",
        "--secrets",
        "--no-secrets",
        "--start",
        "--no-start",
      ]),
    ).toEqual({ image: false, secrets: false, start: false });
  });

  it("lets every negative win when all six flags are present in reverse", () => {
    expect(
      parseInstallOffers([
        "--no-start",
        "--start",
        "--no-secrets",
        "--secrets",
        "--no-image",
        "--image",
      ]),
    ).toEqual({ image: false, secrets: false, start: false });
  });

  it("lets every negative win when the six flags are interleaved across pairs", () => {
    expect(
      parseInstallOffers([
        "--start",
        "--image",
        "--secrets",
        "--no-start",
        "--no-image",
        "--no-secrets",
      ]),
    ).toEqual({ image: false, secrets: false, start: false });
  });

  it("reads all three when the pairs are shuffled among each other", () => {
    expect(parseInstallOffers(["--start", "--no-image", "--secrets"])).toEqual({
      image: false,
      secrets: true,
      start: true,
    });
  });
});

describe("parseInstallOffers: repetition", () => {
  it("treats a positive flag repeated many times as a single true", () => {
    expect(parseInstallOffers(Array.from({ length: 50 }, () => "--start"))).toEqual({
      ...NONE,
      start: true,
    });
  });

  it("treats a negative flag repeated many times as a single false", () => {
    expect(parseInstallOffers(Array.from({ length: 50 }, () => "--no-image"))).toEqual({
      ...NONE,
      image: false,
    });
  });

  it("lets one negative beat fifty positives that follow it", () => {
    const argv = ["--no-start", ...Array.from({ length: 50 }, () => "--start")];
    expect(parseInstallOffers(argv)).toEqual({ ...NONE, start: false });
  });

  it("lets one negative beat fifty positives that precede it", () => {
    const argv = [...Array.from({ length: 50 }, () => "--secrets"), "--no-secrets"];
    expect(parseInstallOffers(argv)).toEqual({ ...NONE, secrets: false });
  });

  it("lets one negative beat positives on both sides of it", () => {
    const argv = [
      ...Array.from({ length: 20 }, () => "--image"),
      "--no-image",
      ...Array.from({ length: 20 }, () => "--image"),
    ];
    expect(parseInstallOffers(argv)).toEqual({ ...NONE, image: false });
  });
});

describe("parseInstallOffers: the pairs do not interfere", () => {
  it("does not let --image touch secrets or start", () => {
    expect(parseInstallOffers(["--image"])).toEqual({ ...NONE, image: true });
  });

  it("does not let --no-image touch secrets or start", () => {
    expect(parseInstallOffers(["--no-image"])).toEqual({ ...NONE, image: false });
  });

  it("does not let --secrets touch image or start", () => {
    expect(parseInstallOffers(["--secrets"])).toEqual({ ...NONE, secrets: true });
  });

  it("does not let --no-secrets touch image or start", () => {
    expect(parseInstallOffers(["--no-secrets"])).toEqual({ ...NONE, secrets: false });
  });

  it("does not let --start touch image or secrets", () => {
    expect(parseInstallOffers(["--start"])).toEqual({ ...NONE, start: true });
  });

  it("does not let --no-start touch image or secrets", () => {
    expect(parseInstallOffers(["--no-start"])).toEqual({ ...NONE, start: false });
  });

  it("does not let a contradicted pair drag its neighbours to false", () => {
    expect(parseInstallOffers(["--start", "--no-start", "--image", "--secrets"])).toEqual({
      image: true,
      secrets: true,
      start: false,
    });
  });
});

describe("parseInstallOffers: nothing stated", () => {
  it("returns all undefined for an empty argv", () => {
    expect(parseInstallOffers([])).toEqual(NONE);
  });

  it("returns all undefined for argv holding only unrelated arguments", () => {
    expect(
      parseInstallOffers(["install", "--verbose", "-x", "ghostrail", "--repo=owner/name", ""]),
    ).toEqual(NONE);
  });

  it("ignores unrelated arguments surrounding real flags", () => {
    expect(
      parseInstallOffers([
        "install",
        "--verbose",
        "--start",
        "extra",
        "--no-image",
        "--dry-run",
        "",
      ]),
    ).toEqual({ image: false, secrets: undefined, start: true });
  });
});

describe("parseInstallOffers: near misses do not count as flags", () => {
  // The spec names exactly six flags: --image/--no-image, --secrets/--no-secrets,
  // --start/--no-start. Anything else is an argument the parser has no opinion
  // about, so every field stays "no preference stated".
  const lookalikes = [
    "--images",
    "--no-images",
    "--secret",
    "--no-secret",
    "--start-now",
    "--no-start-now",
    "-start",
    "-image",
    "start",
    "image",
    "secrets",
    "no-start",
    "--START",
    "--Start",
    "--NO-START",
    "--No-Image",
    "--SECRETS",
    "---start",
    "--start ",
    " --start",
    "--start=true",
    "--no-start=false",
    "--image=1",
    "--startx",
    "--xstart",
    "--nostart",
    "--no_start",
    "--no start",
  ];

  it.each(lookalikes)("leaves every field undefined for %j", (arg) => {
    expect(parseInstallOffers([arg])).toEqual(NONE);
  });

  it("leaves every field undefined for all of the lookalikes at once", () => {
    expect(parseInstallOffers(lookalikes)).toEqual(NONE);
  });

  it("reads the real flags even when lookalikes are mixed in", () => {
    expect(parseInstallOffers(["--images", "--start", "--START", "--no-secret"])).toEqual({
      image: undefined,
      secrets: undefined,
      start: true,
    });
  });

  it("does not let a lookalike cancel a real negative", () => {
    expect(parseInstallOffers(["--no-start", "--start-now", "--START"])).toEqual({
      ...NONE,
      start: false,
    });
  });
});

describe("parseInstallOffers: a flag sitting where a value would", () => {
  // The spec describes parseInstallOffers purely in terms of which flags are
  // present in argv. It says nothing about options that take values, so it does
  // not say whether "--repo --no-start" means "a repo literally named
  // --no-start" or "the --no-start flag". Both readings are consistent with the
  // written intent, so this is left unasserted rather than guessed at.
  // The spec now fixes this: presence scan, not a positional parse. A flag
  // anywhere counts, because install forwards argv to a command that does take
  // values, and a positional reading would mean tracking every such flag.
  it("counts a flag even where another option would take a value", () => {
    expect(parseInstallOffers(["--repo", "--no-start"])).toEqual({ ...NONE, start: false });
  });

  it("counts a positive flag after a value-taking option", () => {
    expect(parseInstallOffers(["--config", "--start"])).toEqual({ ...NONE, start: true });
  });

  it("still lets a genuine negative win when a lookalike value sits nearby", () => {
    // Whatever the reading above, "--no-start" appearing on its own later in
    // argv is unambiguously the flag, and the negative wins.
    expect(parseInstallOffers(["--start", "--repo", "owner/name", "--no-start"])).toEqual({
      ...NONE,
      start: false,
    });
  });
});

describe("parseInstallOffers: large inputs", () => {
  it("finds a lone negative buried in a very long argv", () => {
    const argv = Array.from({ length: 10_000 }, (_, i) => `--arg-${i}`);
    argv[7_777] = "--no-start";
    expect(parseInstallOffers(argv)).toEqual({ ...NONE, start: false });
  });

  it("lets the negative win over thousands of positives in a very long argv", () => {
    const argv: string[] = [];
    for (let i = 0; i < 5_000; i += 1) {
      argv.push("--image", `--noise-${i}`);
    }
    argv.push("--no-image");
    expect(parseInstallOffers(argv)).toEqual({ ...NONE, image: false });
  });

  it("returns all undefined for a very long argv of unrelated arguments", () => {
    const argv = Array.from({ length: 10_000 }, (_, i) => `value-${i}`);
    expect(parseInstallOffers(argv)).toEqual(NONE);
  });
});

describe("parseInstallOffers: the returned shape", () => {
  it("reports exactly the three declared fields", () => {
    expect(Object.keys(parseInstallOffers(["--start"])).sort()).toEqual([
      "image",
      "secrets",
      "start",
    ]);
  });

  it("never returns a value outside true, false and undefined", () => {
    const result = parseInstallOffers(["--image", "--no-secrets", "--start", "noise"]);
    for (const value of [result.image, result.secrets, result.start]) {
      expect([true, false, undefined]).toContain(value);
    }
  });

  it("does not mutate the argv it was given", () => {
    const argv = ["--start", "--no-image", "install"];
    const copy = [...argv];
    parseInstallOffers(argv);
    expect(argv).toEqual(copy);
  });
});

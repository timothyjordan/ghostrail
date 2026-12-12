import { describe, expect, it } from "vitest";

import { DEFAULT_FACTORY_IMAGE, parseImageFlags } from "../../src/image/build.js";

/**
 * Oracle: the spec for `parseImageFlags` in
 * "Spec: image build + install offers (`src/image/build.ts`, `src/cli/prompt.ts`)".
 *
 * Stated rules:
 *  - `--tag <value>` sets the tag. So does `-t <value>`.
 *  - With no tag flag, `tag` is DEFAULT_FACTORY_IMAGE.
 *  - A tag flag with no following value is ignored, leaving the default.
 *  - An empty-string value is ignored the same way; the default stands.
 *  - Unknown tokens are ignored.
 *  - The last (valid) occurrence wins when the flag is repeated.
 *
 * The default tag is never spelled as a literal here; it is always read from
 * the exported DEFAULT_FACTORY_IMAGE.
 */
describe("parseImageFlags", () => {
  describe("the default", () => {
    it("returns the default tag and cached: false for an empty argv", () => {
      expect(parseImageFlags([])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("returns the default tag and cached: false when no tag flag is present", () => {
      expect(parseImageFlags(["build", "--verbose", "somewhere"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });

    it("exposes a non-empty default tag", () => {
      // An empty default would produce the unusable `docker build -t ""` the
      // spec explicitly guards against.
      expect(typeof DEFAULT_FACTORY_IMAGE).toBe("string");
      expect(DEFAULT_FACTORY_IMAGE.length).toBeGreaterThan(0);
    });
  });

  describe("`--tag <value>`", () => {
    it("sets the tag", () => {
      expect(parseImageFlags(["--tag", "my-image:v1"]).tag).toBe("my-image:v1");
    });

    it("sets the tag when preceded by other tokens", () => {
      expect(parseImageFlags(["image", "build", "--tag", "my-image:v1"]).tag).toBe("my-image:v1");
    });

    it("sets the tag when followed by other tokens", () => {
      expect(parseImageFlags(["--tag", "my-image:v1", "extra", "tokens"]).tag).toBe("my-image:v1");
    });

    it("preserves a value containing spaces, colons and slashes verbatim", () => {
      const value = "registry.example.com:5000/team name/img:1.0";
      expect(parseImageFlags(["--tag", value]).tag).toBe(value);
    });

    it("preserves surrounding whitespace in the value (no trimming is specified)", () => {
      expect(parseImageFlags(["--tag", "  spaced  "]).tag).toBe("  spaced  ");
    });
  });

  describe("`-t <value>`", () => {
    it("sets the tag", () => {
      expect(parseImageFlags(["-t", "short:flag"]).tag).toBe("short:flag");
    });

    it("sets the tag when surrounded by unrelated tokens", () => {
      expect(parseImageFlags(["noise", "-t", "short:flag", "more-noise"]).tag).toBe("short:flag");
    });
  });

  describe("`--cached`", () => {
    it("sets cached: true when present", () => {
      expect(parseImageFlags(["--cached"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: true,
      });
    });

    it("combines with --tag regardless of order", () => {
      expect(parseImageFlags(["--cached", "--tag", "my:v1"])).toEqual({
        tag: "my:v1",
        cached: true,
      });
      expect(parseImageFlags(["--tag", "my:v1", "--cached"])).toEqual({
        tag: "my:v1",
        cached: true,
      });
    });

    it("does not set cached when `--cached` is consumed as a tag value", () => {
      expect(parseImageFlags(["--tag", "--cached"])).toEqual({
        tag: "--cached",
        cached: false,
      });
    });
  });

  describe("a value-less flag is ignored", () => {
    it("ignores `--tag` as the final argument", () => {
      expect(parseImageFlags(["--tag"])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("ignores `-t` as the final argument", () => {
      expect(parseImageFlags(["-t"])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("ignores a trailing `--tag` that follows other tokens", () => {
      expect(parseImageFlags(["build", "--tag"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });

    it("does not throw when the flag is the only argument", () => {
      expect(() => parseImageFlags(["--tag"])).not.toThrow();
      expect(() => parseImageFlags(["-t"])).not.toThrow();
    });
  });

  describe("an empty-string value is ignored", () => {
    it("ignores `--tag ''` and leaves the default", () => {
      expect(parseImageFlags(["--tag", ""])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("ignores `-t ''` and leaves the default", () => {
      expect(parseImageFlags(["-t", ""])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("ignores an empty value even when more tokens follow", () => {
      expect(parseImageFlags(["--tag", "", "trailing"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });
  });

  describe("unknown tokens are ignored", () => {
    it("ignores tokens that are not tag or cache flags", () => {
      expect(parseImageFlags(["--no-cache", "-q", "--platform", "linux/amd64"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });

    it("ignores a bare empty-string token", () => {
      expect(parseImageFlags(["", "", ""])).toEqual({ tag: DEFAULT_FACTORY_IMAGE, cached: false });
    });

    it("ignores a bare positional that looks like a tag", () => {
      // Only `--tag`/`-t` set the tag; a loose positional is an unknown token.
      expect(parseImageFlags(["my-image:v1"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });

    it("ignores near-miss flag spellings", () => {
      expect(parseImageFlags(["--tags", "a"]).tag).toBe(DEFAULT_FACTORY_IMAGE);
      expect(parseImageFlags(["-T", "a"]).tag).toBe(DEFAULT_FACTORY_IMAGE);
      expect(parseImageFlags(["-tag", "a"]).tag).toBe(DEFAULT_FACTORY_IMAGE);
      expect(parseImageFlags(["tag", "a"]).tag).toBe(DEFAULT_FACTORY_IMAGE);
    });

    it("ignores the `--tag=value` form, which the spec does not define", () => {
      // The spec defines only `--tag <value>` and `-t <value>`; every other
      // token is an unknown token, so the default stands. See the ambiguity
      // note in the report if the intended surface includes `=` syntax.
      expect(parseImageFlags(["--tag=my-image:v1"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
      expect(parseImageFlags(["-t=my-image:v1"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });
  });

  describe("the last valid occurrence wins", () => {
    it("takes the last of two `--tag` pairs", () => {
      expect(parseImageFlags(["--tag", "first:1", "--tag", "second:2"]).tag).toBe("second:2");
    });

    it("takes the last of two `-t` pairs", () => {
      expect(parseImageFlags(["-t", "first:1", "-t", "second:2"]).tag).toBe("second:2");
    });

    it("takes the last across a `--tag` then `-t` mix", () => {
      expect(parseImageFlags(["--tag", "first:1", "-t", "second:2"]).tag).toBe("second:2");
    });

    it("takes the last across a `-t` then `--tag` mix", () => {
      expect(parseImageFlags(["-t", "first:1", "--tag", "second:2"]).tag).toBe("second:2");
    });

    it("takes the last of three occurrences, with noise interleaved", () => {
      expect(
        parseImageFlags([
          "build",
          "--tag",
          "a:1",
          "--quiet",
          "-t",
          "b:2",
          "junk",
          "--tag",
          "c:3",
          "trailing",
        ]).tag,
      ).toBe("c:3");
    });
  });

  describe("an invalid later occurrence does not clobber an earlier valid one", () => {
    it("keeps the earlier value when the last `--tag` has no value", () => {
      // "The last valid occurrence wins" plus "a flag with no value is
      // ignored": the dangling flag is ignored, so the earlier pair stands.
      expect(parseImageFlags(["--tag", "keep:me", "--tag"]).tag).toBe("keep:me");
    });

    it("keeps the earlier value when the last `-t` has no value", () => {
      expect(parseImageFlags(["-t", "keep:me", "-t"]).tag).toBe("keep:me");
    });

    it("keeps the earlier value when the last occurrence has an empty value", () => {
      expect(parseImageFlags(["--tag", "keep:me", "--tag", ""]).tag).toBe("keep:me");
    });

    it("keeps the earlier value when the last occurrence is a different flag with an empty value", () => {
      expect(parseImageFlags(["--tag", "keep:me", "-t", ""]).tag).toBe("keep:me");
    });

    it("keeps the earlier value across several invalid trailing occurrences", () => {
      expect(parseImageFlags(["-t", "keep:me", "--tag", "", "-t", ""]).tag).toBe("keep:me");
    });

    it("falls back to the default when every occurrence is invalid", () => {
      expect(parseImageFlags(["--tag", "", "-t", "", "--tag"])).toEqual({
        tag: DEFAULT_FACTORY_IMAGE,
        cached: false,
      });
    });
  });

  describe("a value that itself looks like a flag", () => {
    // The spec says the value is the next argument, with no exception for
    // dash-leading values, and only value-less or empty values are ignored.
    // So the next token is consumed as the value even when it looks like a
    // flag. Flagged as an ambiguity in the report.
    it("consumes `--tag` as the value of a preceding `--tag`", () => {
      expect(parseImageFlags(["--tag", "--tag"]).tag).toBe("--tag");
    });

    it("consumes `--tag` as the value of a preceding `-t`", () => {
      expect(parseImageFlags(["-t", "--tag"]).tag).toBe("--tag");
    });

    it("consumes a dash-leading value verbatim", () => {
      expect(parseImageFlags(["--tag", "-not-a-flag"]).tag).toBe("-not-a-flag");
    });

    it("does not re-parse a token already consumed as a value", () => {
      // "-t" is the value of "--tag"; "x:1" is then a leftover unknown token.
      expect(parseImageFlags(["--tag", "-t", "x:1"]).tag).toBe("-t");
    });

    it("still lets a genuinely later pair win", () => {
      expect(parseImageFlags(["--tag", "--tag", "-t", "real:1"]).tag).toBe("real:1");
    });
  });

  describe("shape and purity", () => {
    it("always returns a non-empty string tag", () => {
      const inputs: string[][] = [
        [],
        ["--tag"],
        ["--tag", ""],
        ["-t"],
        ["-t", ""],
        ["junk"],
        ["--tag", "ok:1"],
      ];
      for (const argv of inputs) {
        const result = parseImageFlags(argv);
        expect(typeof result.tag).toBe("string");
        expect(result.tag.length).toBeGreaterThan(0);
      }
    });

    it("does not mutate the argv it is given", () => {
      const argv = ["build", "--tag", "a:1", "--tag", "b:2", "junk"];
      const snapshot = [...argv];
      parseImageFlags(argv);
      expect(argv).toEqual(snapshot);
    });

    it("returns an equal result for the same input every time", () => {
      const argv = ["--tag", "a:1", "noise", "-t", "b:2"];
      expect(parseImageFlags(argv)).toEqual(parseImageFlags(argv));
    });

    it("returns a fresh object each call, so mutating one cannot affect another", () => {
      const argv = ["--tag", "a:1"];
      const first = parseImageFlags(argv);
      first.tag = "mutated";
      expect(parseImageFlags(argv).tag).toBe("a:1");
    });

    it("accepts a readonly argv", () => {
      const argv: readonly string[] = Object.freeze(["--tag", "frozen:1"]);
      expect(parseImageFlags(argv).tag).toBe("frozen:1");
    });
  });
});

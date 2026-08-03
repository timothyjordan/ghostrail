import { describe, expect, it } from "vitest";
import { type ParsedCommand, parseArgs } from "../src/args.js";

describe("parseArgs (adversarial, spec-only)", () => {
  it("empty input shows help", () => {
    expect(parseArgs([])).toEqual({ command: "help" });
  });

  describe("version tokens (each individually)", () => {
    it("recognizes --version", () => {
      expect(parseArgs(["--version"])).toEqual({ command: "version" });
    });
    it("recognizes -v", () => {
      expect(parseArgs(["-v"])).toEqual({ command: "version" });
    });
    it("recognizes bare version", () => {
      expect(parseArgs(["version"])).toEqual({ command: "version" });
    });
  });

  describe("help tokens (each individually)", () => {
    it("recognizes --help", () => {
      expect(parseArgs(["--help"])).toEqual({ command: "help" });
    });
    it("recognizes -h", () => {
      expect(parseArgs(["-h"])).toEqual({ command: "help" });
    });
    it("recognizes bare help", () => {
      expect(parseArgs(["help"])).toEqual({ command: "help" });
    });
  });

  describe("left-most recognized token wins (both orders)", () => {
    it('["--help","--version"] -> help', () => {
      expect(parseArgs(["--help", "--version"])).toEqual({ command: "help" });
    });
    it('["--version","--help"] -> version', () => {
      expect(parseArgs(["--version", "--help"])).toEqual({ command: "version" });
    });
    it("mixed alias forms still respect earliest position (-v before -h)", () => {
      expect(parseArgs(["-v", "-h"])).toEqual({ command: "version" });
    });
    it("mixed alias forms still respect earliest position (help before version)", () => {
      expect(parseArgs(["help", "version"])).toEqual({ command: "help" });
    });
  });

  describe("recognized token after unrecognized leading tokens", () => {
    it('["deploy","--help"] -> help', () => {
      expect(parseArgs(["deploy", "--help"])).toEqual({ command: "help" });
    });
    it('["deploy","now","--version"] -> version', () => {
      expect(parseArgs(["deploy", "now", "--version"])).toEqual({
        command: "version",
      });
    });
    it("earliest recognized still wins even with leading junk", () => {
      expect(parseArgs(["x", "y", "--version", "--help"])).toEqual({
        command: "version",
      });
    });
  });

  describe("fully unrecognized input -> unknown with raw = first token", () => {
    it('["deploy","now"] -> unknown raw "deploy"', () => {
      expect(parseArgs(["deploy", "now"])).toEqual({
        command: "unknown",
        raw: "deploy",
      });
    });
    it("single unrecognized token", () => {
      expect(parseArgs(["build"])).toEqual({
        command: "unknown",
        raw: "build",
      });
    });
    it("raw is the FIRST token, not any later token", () => {
      expect(parseArgs(["alpha", "beta", "gamma"])).toEqual({
        command: "unknown",
        raw: "alpha",
      });
    });
    it("empty-string first token is preserved as raw", () => {
      expect(parseArgs(["", "nope"])).toEqual({ command: "unknown", raw: "" });
    });
  });

  describe("token matching is exact and case-sensitive", () => {
    it('"Help" is not recognized', () => {
      expect(parseArgs(["Help"])).toEqual({ command: "unknown", raw: "Help" });
    });
    it('"VERSION" is not recognized', () => {
      expect(parseArgs(["VERSION"])).toEqual({
        command: "unknown",
        raw: "VERSION",
      });
    });
    it('"--Version" is not recognized', () => {
      expect(parseArgs(["--Version"])).toEqual({
        command: "unknown",
        raw: "--Version",
      });
    });
    it('"-H" (uppercase) is not recognized', () => {
      expect(parseArgs(["-H"])).toEqual({ command: "unknown", raw: "-H" });
    });
    it('"-V" (uppercase) is not recognized', () => {
      expect(parseArgs(["-V"])).toEqual({ command: "unknown", raw: "-V" });
    });
    it('"HELP" is not recognized', () => {
      expect(parseArgs(["HELP"])).toEqual({ command: "unknown", raw: "HELP" });
    });
  });

  describe("whitespace-padded tokens are not recognized", () => {
    it('"help " (trailing space) is not recognized', () => {
      expect(parseArgs(["help "])).toEqual({
        command: "unknown",
        raw: "help ",
      });
    });
    it('" -v" (leading space) is not recognized', () => {
      expect(parseArgs([" -v"])).toEqual({ command: "unknown", raw: " -v" });
    });
    it('" version " (both sides) is not recognized', () => {
      expect(parseArgs([" version "])).toEqual({
        command: "unknown",
        raw: " version ",
      });
    });
    it('"\\t--help" (tab-padded) is not recognized', () => {
      expect(parseArgs(["\t--help"])).toEqual({
        command: "unknown",
        raw: "\t--help",
      });
    });
    it("padded token does not block a later exact recognized token", () => {
      expect(parseArgs(["help ", "--version"])).toEqual({ command: "version" });
    });
  });

  describe("does not mutate its argument", () => {
    it("recognized-token input array is unchanged", () => {
      const input = ["deploy", "now", "--version"];
      const copy = [...input];
      parseArgs(input);
      expect(input).toEqual(copy);
      expect(input.length).toBe(3);
    });
    it("unknown input array is unchanged", () => {
      const input = ["deploy", "now"];
      const copy = [...input];
      parseArgs(input);
      expect(input).toEqual(copy);
    });
    it("empty input array is unchanged", () => {
      const input: string[] = [];
      parseArgs(input);
      expect(input).toEqual([]);
    });
  });

  describe("never throws for ordinary string inputs", () => {
    it("handles a variety of odd-but-valid string arrays", () => {
      const cases: readonly string[][] = [
        [],
        [""],
        ["--help"],
        ["deploy", "now"],
        [" ", "\t", "\n"],
        ["--VERSION", "help"],
        ["a".repeat(1000)],
        ["🚀", "version"],
      ];
      for (const c of cases) {
        expect(() => parseArgs(c)).not.toThrow();
      }
    });
  });

  describe("return value is always a valid ParsedCommand shape", () => {
    it("version/help variants never carry a raw field", () => {
      const help: ParsedCommand = parseArgs(["--help"]);
      const version: ParsedCommand = parseArgs(["--version"]);
      expect(help).toEqual({ command: "help" });
      expect(version).toEqual({ command: "version" });
    });
    it("unknown always carries a string raw equal to first token", () => {
      const result = parseArgs(["nope", "still-nope"]);
      expect(result.command).toBe("unknown");
      if (result.command === "unknown") {
        expect(typeof result.raw).toBe("string");
        expect(result.raw).toBe("nope");
      }
    });
  });
});

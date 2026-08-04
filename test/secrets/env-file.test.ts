import { describe, expect, it } from "vitest";
import { isSecretKey, parseEnvFile, secretValuesOf } from "../../src/secrets/index.js";

describe("parseEnvFile", () => {
  it("parses simple KEY=VALUE lines", () => {
    expect(parseEnvFile("A=1\nB=2")).toEqual({ A: "1", B: "2" });
  });

  it("ignores comments and blank/whitespace-only lines", () => {
    expect(parseEnvFile("# c\n\n   \nA=1")).toEqual({ A: "1" });
  });

  it("strips a leading export prefix", () => {
    expect(parseEnvFile("export A=1")).toEqual({ A: "1" });
  });

  it("removes wrapping double quotes", () => {
    expect(parseEnvFile('A="x y"')).toEqual({ A: "x y" });
  });

  it("removes wrapping single quotes", () => {
    expect(parseEnvFile("A='x'")).toEqual({ A: "x" });
  });

  it("preserves = inside the value", () => {
    expect(parseEnvFile("A=b=c")).toEqual({ A: "b=c" });
  });

  it("trims whitespace around key and value", () => {
    expect(parseEnvFile("  A = 1 ")).toEqual({ A: "1" });
  });

  it("skips lines without =", () => {
    expect(parseEnvFile("noeq")).toEqual({});
  });

  it("skips lines with an empty key", () => {
    expect(parseEnvFile("=v")).toEqual({});
  });

  it("keeps an unmatched/one-sided quote literally", () => {
    expect(parseEnvFile('A="unterminated')).toEqual({ A: '"unterminated' });
  });

  it("does not trim inner text of a quoted value", () => {
    expect(parseEnvFile('A="  spaced  "')).toEqual({ A: "  spaced  " });
  });

  it("lets a later duplicate key win", () => {
    expect(parseEnvFile("A=1\nA=2")).toEqual({ A: "2" });
  });

  it("never throws on arbitrary input and returns an object", () => {
    const result = parseEnvFile("=\n==\n\n#");
    expect(result).toEqual({});
    expect(typeof result).toBe("object");
  });
});

describe("isSecretKey", () => {
  it("returns true for known exact secret keys", () => {
    expect(isSecretKey("LINEAR_API_KEY")).toBe(true);
    expect(isSecretKey("ANTHROPIC_API_KEY")).toBe(true);
    expect(isSecretKey("GH_TOKEN")).toBe(true);
    expect(isSecretKey("GITHUB_TOKEN")).toBe(true);
    expect(isSecretKey("NPM_TOKEN")).toBe(true);
  });

  it("returns true for secret-suffix keys", () => {
    expect(isSecretKey("FOO_TOKEN")).toBe(true);
    expect(isSecretKey("MY_SECRET")).toBe(true);
    expect(isSecretKey("DB_PASSWORD")).toBe(true);
    expect(isSecretKey("SERVICE_APIKEY")).toBe(true);
    expect(isSecretKey("PASSWORD")).toBe(true);
  });

  it("matches the suffix case-insensitively", () => {
    expect(isSecretKey("service_key")).toBe(true);
  });

  it("returns false for non-secret keys", () => {
    expect(isSecretKey("FOO")).toBe(false);
    expect(isSecretKey("PATH")).toBe(false);
    expect(isSecretKey("HOME")).toBe(false);
  });
});

describe("secretValuesOf", () => {
  it("returns distinct secret values in first-appearance order", () => {
    expect(secretValuesOf({ LINEAR_API_KEY: "abcdef", FOO: "bar", X_TOKEN: "abcdef" })).toEqual([
      "abcdef",
    ]);
  });

  it("skips values shorter than 6 characters", () => {
    expect(secretValuesOf({ A_KEY: "short" })).toEqual([]);
  });

  it("keeps values of length >= 6", () => {
    expect(secretValuesOf({ A_KEY: "sixsix" })).toEqual(["sixsix"]);
  });

  it("ignores non-secret keys", () => {
    expect(secretValuesOf({ PATH: "/usr/bin/longvalue" })).toEqual([]);
  });

  it("skips undefined values", () => {
    expect(secretValuesOf({ A_KEY: undefined })).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  CLONE_TOKEN_ENV,
  cloneCredentialArgs,
  isGithubHttps,
} from "../../src/backend/git-credentials.js";

// Spec-derived tests. Oracle comes from SPEC.md contract, never the impl.

describe("CLONE_TOKEN_ENV", () => {
  it("is the env var name the clone credential helper reads the token from", () => {
    expect(CLONE_TOKEN_ENV).toBe("GHOSTRAIL_GIT_TOKEN");
  });
});

describe("isGithubHttps", () => {
  it("is true for a plain https github url", () => {
    expect(isGithubHttps("https://github.com/o/r.git")).toBe(true);
  });

  it("tolerates surrounding whitespace", () => {
    expect(isGithubHttps("  https://github.com/o/r  ")).toBe(true);
  });

  it("is host-case-insensitive", () => {
    expect(isGithubHttps("https://GitHub.com/o/r")).toBe(true);
  });

  it("is false for ssh/scp form (git@github.com:o/r.git)", () => {
    expect(isGithubHttps("git@github.com:o/r.git")).toBe(false);
  });

  it("is false for ssh:// url", () => {
    expect(isGithubHttps("ssh://git@github.com/o/r.git")).toBe(false);
  });

  it("is false for a non-github host over https", () => {
    expect(isGithubHttps("https://gitlab.com/o/r.git")).toBe(false);
  });

  it("is false for http (not https)", () => {
    expect(isGithubHttps("http://github.com/o/r")).toBe(false);
  });

  it("is false for an absolute local path", () => {
    expect(isGithubHttps("/tmp/repo")).toBe(false);
  });

  it("is false for a relative local path", () => {
    expect(isGithubHttps("../repo")).toBe(false);
  });

  it("is false for the empty string", () => {
    expect(isGithubHttps("")).toBe(false);
  });
});

describe("cloneCredentialArgs", () => {
  const tokenRef = `$${CLONE_TOKEN_ENV}`; // "$GHOSTRAIL_GIT_TOKEN"

  it("returns [] when hasToken is false, even for a github https url", () => {
    expect(cloneCredentialArgs("https://github.com/o/r.git", false)).toEqual([]);
  });

  it("returns [] for a non-github url even when a token is present", () => {
    expect(cloneCredentialArgs("https://gitlab.com/o/r.git", true)).toEqual([]);
  });

  it("returns [] for ssh form even when a token is present", () => {
    expect(cloneCredentialArgs("git@github.com:o/r.git", true)).toEqual([]);
  });

  describe("when hasToken is true AND url is github https", () => {
    const args = cloneCredentialArgs("https://github.com/o/r.git", true);

    it("is a 2-element array starting with -c", () => {
      expect(Array.isArray(args)).toBe(true);
      expect(args).toHaveLength(2);
      expect(args[0]).toBe("-c");
    });

    it("second element is a github https credential helper config", () => {
      expect(typeof args[1]).toBe("string");
      expect(String(args[1]).startsWith("credential.https://github.com.helper=")).toBe(true);
    });

    it("references the token by env variable, not a value", () => {
      expect(args[1]).toContain(tokenRef);
    });

    it("uses the x-access-token username", () => {
      expect(args[1]).toContain("x-access-token");
    });
  });
});

import { describe, expect, it } from "vitest";
import { parseCommandFlags } from "../../src/cli/commands.js";
import { REDACTION, redactSecrets } from "../../src/secrets/redact.js";

describe("REDACTION", () => {
  it("is the string '***'", () => {
    expect(REDACTION).toBe("***");
  });
});

describe("redactSecrets", () => {
  it("replaces every occurrence of a secret with REDACTION", () => {
    expect(redactSecrets("key=abcdef123 more abcdef123", ["abcdef123"])).toBe("key=*** more ***");
  });

  it("ignores a secret shorter than 6 chars (2 chars)", () => {
    expect(redactSecrets("hello", ["hi"])).toBe("hello");
  });

  it("ignores a 5-char secret", () => {
    expect(redactSecrets("abcde here", ["abcde"])).toBe("abcde here");
  });

  it("redacts a 6-char secret (boundary)", () => {
    expect(redactSecrets("abcdef here", ["abcdef"])).toBe("*** here");
  });

  it("redacts multiple secrets", () => {
    expect(redactSecrets("A=longsecret1 B=longsecret2", ["longsecret1", "longsecret2"])).toBe(
      "A=*** B=***",
    );
  });

  it("returns text unchanged for an empty secrets array", () => {
    expect(redactSecrets("some text here", [])).toBe("some text here");
  });

  it("returns text unchanged when no secret occurs in it", () => {
    expect(redactSecrets("nothing to see here", ["longsecret1"])).toBe("nothing to see here");
  });

  it("does not mutate a frozen secrets array and preserves text equality", () => {
    const secrets = Object.freeze(["longsecret1"]);
    const text = "A=longsecret1";
    expect(() => redactSecrets(text, secrets)).not.toThrow();
    const result = redactSecrets(text, secrets);
    expect(result).toBe("A=***");
    expect(secrets).toEqual(["longsecret1"]);
    expect(text).toBe("A=longsecret1");
  });

  it("uses REDACTION as the replacement and removes the secret value", () => {
    const secret = "abcdef123";
    const result = redactSecrets("token=abcdef123", [secret]);
    expect(result).toContain("***");
    expect(result).not.toContain(secret);
    expect(result).toBe("token=***");
  });
});

describe("parseCommandFlags", () => {
  it("returns defaults when argv is empty", () => {
    expect(parseCommandFlags([], { config: "ghostrail.toml", repo: "/cwd" })).toEqual({
      config: "ghostrail.toml",
      repo: "/cwd",
    });
  });

  it("sets config from --config and keeps default repo", () => {
    expect(
      parseCommandFlags(["--config", "custom.toml"], {
        config: "ghostrail.toml",
        repo: "/cwd",
      }),
    ).toEqual({ config: "custom.toml", repo: "/cwd" });
  });

  it("sets both config and repo from short forms -c and -C", () => {
    expect(
      parseCommandFlags(["-c", "a.toml", "-C", "/r"], {
        config: "ghostrail.toml",
        repo: "/cwd",
      }),
    ).toEqual({ config: "a.toml", repo: "/r" });
  });

  it("lets a later occurrence win", () => {
    expect(
      parseCommandFlags(["--repo", "/x", "--repo", "/y"], {
        config: "ghostrail.toml",
        repo: "/cwd",
      }),
    ).toEqual({ config: "ghostrail.toml", repo: "/y" });
  });

  it("ignores an unknown token", () => {
    expect(
      parseCommandFlags(["frob", "--config", "c"], {
        config: "ghostrail.toml",
        repo: "/cwd",
      }),
    ).toEqual({ config: "c", repo: "/cwd" });
  });

  it("ignores a trailing flag with no following value", () => {
    expect(
      parseCommandFlags(["--config"], {
        config: "ghostrail.toml",
        repo: "/cwd",
      }),
    ).toEqual({ config: "ghostrail.toml", repo: "/cwd" });
  });

  it("does not mutate a frozen defaults object", () => {
    const defaults = Object.freeze({ config: "ghostrail.toml", repo: "/cwd" });
    expect(() => parseCommandFlags(["--repo", "/y"], defaults)).not.toThrow();
    const result = parseCommandFlags(["--repo", "/y"], defaults);
    expect(result).toEqual({ config: "ghostrail.toml", repo: "/y" });
    expect(defaults).toEqual({ config: "ghostrail.toml", repo: "/cwd" });
    expect(result).not.toBe(defaults);
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_FORWARD_ENV } from "../../src/factory/build.js";

/**
 * Contract for the container backend's default credential-forwarding list.
 * The oracle here is the spec, not the current array contents: these are the
 * host env var NAMES a run must always be able to see so the agent and gate
 * have their credentials.
 */
describe("DEFAULT_FORWARD_ENV", () => {
  const REQUIRED = [
    // agent auth, both billing rails
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    // GitHub credentials
    "GH_TOKEN",
    "GITHUB_TOKEN",
    // tracker credential
    "LINEAR_API_KEY",
  ] as const;

  it("includes each required credential name", () => {
    for (const name of REQUIRED) {
      expect(DEFAULT_FORWARD_ENV).toContain(name);
    }
  });

  it("has no duplicate entries", () => {
    expect(new Set(DEFAULT_FORWARD_ENV).size).toBe(DEFAULT_FORWARD_ENV.length);
  });

  it("contains only env var NAMES, not values", () => {
    const NAME_RE = /^[A-Z][A-Z0-9_]*$/;
    for (const entry of DEFAULT_FORWARD_ENV) {
      expect(typeof entry).toBe("string");
      expect(entry.length).toBeGreaterThan(0);
      expect(entry).toMatch(NAME_RE);
    }
  });
});

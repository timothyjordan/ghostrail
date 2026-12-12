import { describe, expect, it } from "vitest";
import {
  CONTAINER_DEFAULT_FORWARD_ENV,
  DEFAULT_FORWARD_ENV,
  containerForwardEnv,
} from "../../src/factory/build.js";

/**
 * Contract for the credential list and the container backend's default
 * credential-forwarding list.
 */
describe("DEFAULT_FORWARD_ENV", () => {
  const REQUIRED = [
    // agent auth, both billing rails
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    // GitHub credentials
    "GH_TOKEN",
    "GITHUB_TOKEN",
    // tracker credential (host-only, scaffolded by secrets-setup)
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

describe("container forwardEnv", () => {
  it("excludes LINEAR_API_KEY from CONTAINER_DEFAULT_FORWARD_ENV", () => {
    expect(CONTAINER_DEFAULT_FORWARD_ENV).not.toContain("LINEAR_API_KEY");
    expect(CONTAINER_DEFAULT_FORWARD_ENV).toContain("ANTHROPIC_API_KEY");
    expect(CONTAINER_DEFAULT_FORWARD_ENV).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(CONTAINER_DEFAULT_FORWARD_ENV).toContain("GH_TOKEN");
    expect(CONTAINER_DEFAULT_FORWARD_ENV).toContain("GITHUB_TOKEN");
  });

  it("excludes LINEAR_API_KEY from containerForwardEnv for every agent kind", () => {
    for (const kind of ["claude-code", "codex", "antigravity"] as const) {
      const forwarded = containerForwardEnv(kind);
      expect(forwarded).not.toContain("LINEAR_API_KEY");
      expect(new Set(forwarded).size).toBe(forwarded.length);
    }
  });
});

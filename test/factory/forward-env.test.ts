import { describe, expect, it } from "vitest";
import { listAgentConnectors } from "../../src/agent/registry.js";
import {
  CONTAINER_DEFAULT_FORWARD_ENV,
  DEFAULT_FORWARD_ENV,
  containerForwardEnv,
} from "../../src/factory/build.js";
import { ALLOWED_REPO_ENV_KEYS, KNOWN_SECRETS } from "../../src/secrets/index.js";

/**
 * Contract for the credential list and the container backend's default
 * credential-forwarding list.
 */
describe("DEFAULT_FORWARD_ENV", () => {
  const REQUIRED = [
    // claude-code auth, both billing rails
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    // codex auth
    "OPENAI_API_KEY",
    // antigravity auth
    "GEMINI_API_KEY",
    "AGY_ADC_AUTH",
    // muse auth
    "MUSE_API_KEY",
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

  it("includes every authEnvVar declared by every registered agent connector", () => {
    const knownKeys = new Set(KNOWN_SECRETS.map((spec) => spec.key));
    for (const connector of listAgentConnectors()) {
      for (const envVar of connector.capabilities.authEnvVars) {
        expect(DEFAULT_FORWARD_ENV).toContain(envVar);
        expect(knownKeys.has(envVar)).toBe(true);
        expect(ALLOWED_REPO_ENV_KEYS.has(envVar)).toBe(true);
      }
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
  it("keeps CONTAINER_DEFAULT_FORWARD_ENV limited to shared GitHub credentials", () => {
    expect(CONTAINER_DEFAULT_FORWARD_ENV).toEqual(["GH_TOKEN", "GITHUB_TOKEN"]);
    expect(CONTAINER_DEFAULT_FORWARD_ENV).not.toContain("LINEAR_API_KEY");
  });

  it("forwards only the active connector authEnvVars plus shared GitHub credentials and excludes LINEAR_API_KEY", () => {
    const connectors = listAgentConnectors();
    for (const connector of connectors) {
      const forwarded = containerForwardEnv(connector.kind);
      expect(forwarded).not.toContain("LINEAR_API_KEY");
      expect(forwarded).toContain("GH_TOKEN");
      expect(forwarded).toContain("GITHUB_TOKEN");
      for (const envVar of connector.capabilities.authEnvVars) {
        expect(forwarded).toContain(envVar);
      }
      for (const other of connectors) {
        if (other.kind === connector.kind) continue;
        for (const otherVar of other.capabilities.authEnvVars) {
          if (!connector.capabilities.authEnvVars.includes(otherVar)) {
            expect(forwarded).not.toContain(otherVar);
          }
        }
      }
      expect(new Set(forwarded).size).toBe(forwarded.length);
    }
  });
});

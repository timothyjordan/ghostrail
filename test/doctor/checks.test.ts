import { describe, expect, it } from "vitest";
import {
  checkBackend,
  checkClaudeAuthCredential,
  checkClaudeProbe,
  checkClaudeProfile,
  checkConfig,
  checkGate,
  checkGithubCredential,
  checkGithubProbe,
  checkHistory,
  checkLinearCredential,
  checkLinearProbe,
  checkPrompt,
  checkRespondIgnoreAuthors,
  classifyCredential,
  scriptNameOf,
  unresolvedGateCommands,
} from "../../src/doctor/checks.js";

/**
 * Contract: specs/doctor-command.spec.md, "Behavior" > "Checks performed".
 * These assert the rules stated there, not whatever the implementation happens
 * to do.
 */

describe("checkConfig", () => {
  it("passes when the config parsed", () => {
    const check = checkConfig({ ok: true });
    expect(check.status).toBe("pass");
  });

  it("fails and names every dotted-path error when the config did not parse", () => {
    const check = checkConfig({
      ok: false,
      errors: [
        { path: "backend.kind", message: "must be one of ..." },
        { path: "", message: "invalid TOML" },
      ],
    });
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("config error at backend.kind: must be one of ...");
    expect(check.detail).toContain("config error at (root): invalid TOML");
  });
});

describe("checkPrompt", () => {
  it("fails when the prompt file does not exist", () => {
    const check = checkPrompt({
      field: "agent.prompt",
      path: "prompts/fix.md",
      exists: false,
      committed: false,
    });
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("does not exist");
    expect(check.fix).toContain("prompts/fix.md");
  });

  it("fails when the prompt exists on disk but is not committed", () => {
    const check = checkPrompt({
      field: "respond.prompt",
      path: "prompts/respond.md",
      exists: true,
      committed: false,
    });
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("not committed");
    expect(check.fix).toContain("git");
  });

  it("passes when the prompt exists and is committed", () => {
    const check = checkPrompt({
      field: "triage.prompt",
      path: "prompts/triage.md",
      exists: true,
      committed: true,
    });
    expect(check.status).toBe("pass");
  });
});

describe("scriptNameOf", () => {
  it.each([
    ["pnpm lint", "lint"],
    ["pnpm run lint", "lint"],
    ["npm run lint", "lint"],
    ["npm run-script lint", "lint"],
    ["yarn lint", "lint"],
  ])("resolves %s to the script name %s", (command, expected) => {
    expect(scriptNameOf(command)).toBe(expected);
  });

  it.each([
    "pnpm install --frozen-lockfile",
    "pnpm install",
    "npm install",
    "npm test",
    "make test",
    "go test ./...",
  ])("does not resolve a package-manager builtin or unrelated command: %s", (command) => {
    expect(scriptNameOf(command)).toBeUndefined();
  });
});

describe("unresolvedGateCommands", () => {
  it("names commands whose script is missing from package.json", () => {
    const unresolved = unresolvedGateCommands(
      ["pnpm lint", "pnpm typecheck", "pnpm install --frozen-lockfile"],
      { lint: "biome check ." },
    );
    expect(unresolved).toEqual(["pnpm typecheck"]);
  });

  it("checks nothing when there is no package.json to read", () => {
    expect(unresolvedGateCommands(["pnpm lint"], undefined)).toEqual([]);
  });

  it("does not flag a command it cannot parse as a script invocation", () => {
    expect(unresolvedGateCommands(["make test"], {})).toEqual([]);
  });
});

describe("checkGate", () => {
  it("fails when [gate].commands is empty", () => {
    const check = checkGate([], undefined);
    expect(check.status).toBe("fail");
  });

  it("warns and names the command when a script does not resolve", () => {
    const check = checkGate(["pnpm lint", "pnpm typecheck"], { lint: "biome check ." });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("pnpm typecheck");
    expect(check.detail).not.toContain("pnpm lint,");
  });

  it("passes when every command resolves or cannot be checked", () => {
    const check = checkGate(["pnpm lint", "make test"], { lint: "biome check ." });
    expect(check.status).toBe("pass");
  });
});

describe("checkBackend", () => {
  it("passes local-worktree without touching docker at all", () => {
    const check = checkBackend({ kind: "local-worktree", quick: false });
    expect(check.status).toBe("pass");
  });

  it("warns and says which checks were skipped under --quick, for a container backend", () => {
    const check = checkBackend({ kind: "container", quick: true });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("--quick");
  });

  it("fails when docker is unreachable", () => {
    const check = checkBackend({ kind: "container", quick: false, dockerAvailable: false });
    expect(check.status).toBe("fail");
    expect(check.fix).toContain("docker version");
  });

  it("warns about the default alpine:3 image without checking its local presence", () => {
    const check = checkBackend({ kind: "container", quick: false, dockerAvailable: true });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("alpine:3");
    expect(check.fix).toContain("ghostrail image build");
  });

  it("fails when a configured image is not present locally", () => {
    const check = checkBackend({
      kind: "container",
      quick: false,
      image: "ghostrail-factory:local",
      dockerAvailable: true,
      imagePresent: false,
    });
    expect(check.status).toBe("fail");
    expect(check.fix).toBe("ghostrail image build --tag ghostrail-factory:local");
  });

  it("passes when docker is reachable and the configured image is present", () => {
    const check = checkBackend({
      kind: "container",
      quick: false,
      image: "ghostrail-factory:local",
      dockerAvailable: true,
      imagePresent: true,
    });
    expect(check.status).toBe("pass");
  });
});

describe("checkClaudeProfile", () => {
  it("passes with no profile in use", () => {
    const check = checkClaudeProfile({ present: false, missingPins: [] });
    expect(check.status).toBe("pass");
  });

  it("notes the HOME redirect and .credentials.json exclusion when a profile exists", () => {
    const check = checkClaudeProfile({ present: true, missingPins: [] });
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("HOME");
    expect(check.detail).toContain(".credentials.json");
  });

  it("warns and names a requested-but-missing pinned skill", () => {
    const check = checkClaudeProfile({ present: true, missingPins: ["testbotpro"] });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("testbotpro");
    expect(check.fix).toContain("testbotpro");
  });
});

describe("classifyCredential", () => {
  it("classifies unset, blank, and set", () => {
    expect(classifyCredential(undefined)).toBe("unset");
    expect(classifyCredential("   ")).toBe("blank");
    expect(classifyCredential("sk-real-value")).toBe("set");
  });
});

describe("checkClaudeAuthCredential", () => {
  it("fails when neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set", () => {
    const check = checkClaudeAuthCredential(undefined, undefined);
    expect(check.status).toBe("fail");
  });

  it("fails when ANTHROPIC_API_KEY is set but blank, even if OAuth is fine", () => {
    const check = checkClaudeAuthCredential("   ", "a-real-token");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("ANTHROPIC_API_KEY");
  });

  it("fails when CLAUDE_CODE_OAUTH_TOKEN is set but blank", () => {
    const check = checkClaudeAuthCredential(undefined, "\t\n");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("warns when both are set, since the API key silently wins over a good token", () => {
    const check = checkClaudeAuthCredential("sk-api-key", "oauth-token");
    expect(check.status).toBe("warn");
  });

  it("passes and names which credential is in use when exactly one is set", () => {
    const anthropicOnly = checkClaudeAuthCredential("sk-api-key", undefined);
    expect(anthropicOnly.status).toBe("pass");
    expect(anthropicOnly.detail).toContain("ANTHROPIC_API_KEY");

    const oauthOnly = checkClaudeAuthCredential(undefined, "oauth-token");
    expect(oauthOnly.status).toBe("pass");
    expect(oauthOnly.detail).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("never includes the credential's value in its output", () => {
    const check = checkClaudeAuthCredential("sk-super-secret-value", "oauth-super-secret-value");
    const text = JSON.stringify(check);
    expect(text).not.toContain("sk-super-secret-value");
    expect(text).not.toContain("oauth-super-secret-value");
  });
});

describe("checkLinearCredential", () => {
  it("fails when LINEAR_API_KEY is unset", () => {
    expect(checkLinearCredential(undefined).status).toBe("fail");
  });

  it("fails when LINEAR_API_KEY is set but blank", () => {
    expect(checkLinearCredential("  ").status).toBe("fail");
  });

  it("passes when LINEAR_API_KEY is set", () => {
    expect(checkLinearCredential("lin_api_real").status).toBe("pass");
  });
});

describe("checkGithubCredential", () => {
  it("warns when neither GH_TOKEN nor GITHUB_TOKEN is set and gh is not authenticated", () => {
    const check = checkGithubCredential(undefined, undefined);
    expect(check.status).toBe("warn");
    expect(check.fix).toContain("gh auth login");
  });

  it("fails when required is true and neither GH_TOKEN nor GITHUB_TOKEN is set and gh is not authenticated", () => {
    const check = checkGithubCredential(undefined, undefined, { required: true });
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("github-issues");
    expect(check.fix).toContain("gh auth login");
    expect(check.fix).toContain("secrets-setup");
  });

  it("passes on local-worktree when hostGhAuth is true even without GH_TOKEN", () => {
    const check = checkGithubCredential(undefined, undefined, {
      required: true,
      hostGhAuth: true,
      backendKind: "local-worktree",
    });
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("host `gh` login");
  });

  it("warns on container when hostGhAuth is true without GH_TOKEN", () => {
    const check = checkGithubCredential(undefined, undefined, {
      required: true,
      hostGhAuth: true,
      backendKind: "container",
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("container");
    expect(check.fix).toContain("GH_TOKEN");
  });

  it("warns rather than failing under --quick when neither token is set", () => {
    const check = checkGithubCredential(undefined, undefined, {
      required: true,
      hostGhAuth: false,
      quick: true,
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("--quick");
  });

  it("fails when GH_TOKEN is set but blank even if hostGhAuth is true", () => {
    expect(checkGithubCredential("  ", undefined, { hostGhAuth: true }).status).toBe("fail");
  });

  it("passes when one is set to a real value", () => {
    expect(checkGithubCredential("gh_real", undefined).status).toBe("pass");
    expect(checkGithubCredential(undefined, "gh_real").status).toBe("pass");
  });
});

describe("checkClaudeProbe", () => {
  it("warns and explains when the probe was not run because no credential is usable", () => {
    const check = checkClaudeProbe({ kind: "not-run" }, "local-worktree");
    expect(check.status).toBe("warn");
  });

  it("warns and mentions --quick when skipped", () => {
    const check = checkClaudeProbe({ kind: "skipped" }, "container");
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("--quick");
  });

  it("passes and names the backend when claude answered", () => {
    const check = checkClaudeProbe({ kind: "ok" }, "container");
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("container");
  });

  it("fails with the 401/expired-token fix for an invalid bearer token", () => {
    const check = checkClaudeProbe({ kind: "invalid-token" }, "container");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("401");
    expect(check.fix).toContain("claude setup-token");
  });

  it("fails with the raw error text for any other failure", () => {
    const check = checkClaudeProbe(
      { kind: "error", message: "claude: command not found" },
      "container",
    );
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("claude: command not found");
  });
});

describe("checkLinearProbe", () => {
  it("passes when the key authenticated", () => {
    expect(checkLinearProbe({ kind: "ok" }).status).toBe("pass");
  });

  it("warns and explains why, when the probe was not run", () => {
    const check = checkLinearProbe({
      kind: "not-run",
      reason: "ghostrail.toml failed to parse; no team/project/filter to query",
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("ghostrail.toml failed to parse");
  });

  it("fails and names the fix when the key is rejected", () => {
    const check = checkLinearProbe({ kind: "unauthorized" });
    expect(check.status).toBe("fail");
    expect(check.fix).toContain("Linear");
  });

  it("fails with the raw error text on any other failure", () => {
    const check = checkLinearProbe({ kind: "error", message: "network unreachable" });
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("network unreachable");
  });
});

describe("checkGithubProbe", () => {
  it("passes when the GitHub Issues API authenticated", () => {
    const check = checkGithubProbe({ kind: "ok" });
    expect(check.id).toBe("probe:github-auth");
    expect(check.status).toBe("pass");
  });

  it("warns on not-run and skipped", () => {
    expect(checkGithubProbe({ kind: "not-run", reason: "no token" }).status).toBe("warn");
    const skipped = checkGithubProbe({ kind: "skipped" });
    expect(skipped.status).toBe("warn");
    expect(skipped.detail).toContain("--quick");
  });

  it("fails with a token refresh fix on unauthorized and carries error details otherwise", () => {
    const unauth = checkGithubProbe({ kind: "unauthorized" });
    expect(unauth.status).toBe("fail");
    expect(unauth.fix).toContain("GH_TOKEN");

    const err = checkGithubProbe({ kind: "error", message: "HTTP 404 Not Found" });
    expect(err.status).toBe("fail");
    expect(err.detail).toContain("HTTP 404 Not Found");
  });
});

describe("checkHistory", () => {
  it("passes and says plainly there is no history yet, when the store is empty", () => {
    const check = checkHistory([]);
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("no run history yet");
  });

  it("summarizes recent runs and passes when the most recent one did not fail", () => {
    const check = checkHistory([
      { schemaVersion: 1, runId: "r3", state: "done", gate: [], artifacts: [], events: 1 },
      { schemaVersion: 1, runId: "r2", state: "blocked", gate: [], artifacts: [], events: 1 },
    ]);
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("done");
    expect(check.detail).toContain("blocked");
  });

  it("warns and surfaces the recorded error when the most recent run failed", () => {
    const check = checkHistory([
      {
        schemaVersion: 1,
        runId: "r4",
        state: "failed",
        error: "claude exited 1: 401 Invalid bearer token",
        gate: [],
        artifacts: [],
        events: 1,
      },
    ]);
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("401 Invalid bearer token");
  });

  it("says plainly when the most recent run failed with no recorded error", () => {
    const check = checkHistory([
      { schemaVersion: 1, runId: "r5", state: "failed", gate: [], artifacts: [], events: 1 },
    ]);
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("no error was recorded");
  });
});

/**
 * Oracle: specs/respond-comment-filtering.spec.md (TJ-1667), "Doctor".
 */
describe("checkRespondIgnoreAuthors", () => {
  it("passes and names what is being ignored", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: ["linear", "codecov"],
      sourceHasKnownBot: true,
      unfilteredAuthors: [],
    });
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("linear");
    expect(check.detail).toContain("codecov");
    expect(check.fix).toBeUndefined();
  });

  it("warns when a source with a known bot is ignoring nothing, and names the key to set", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: [],
      sourceHasKnownBot: true,
      unfilteredAuthors: [],
    });
    expect(check.status).toBe("warn");
    expect(check.fix).toContain("ignore_authors");
  });

  it("warns when open PRs carry comments respond would act on, naming those authors", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: [],
      sourceHasKnownBot: false,
      unfilteredAuthors: ["dependabot", "codecov"],
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("dependabot");
    expect(check.detail).toContain("codecov");
    expect(check.fix).toContain("dependabot");
  });

  it("warns only about bot-like unfiltered authors when some authors are already ignored", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: ["linear"],
      sourceHasKnownBot: true,
      unfilteredAuthors: ["alice", "vercel[bot]", "coderabbitai[bot]"],
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("vercel[bot]");
    expect(check.detail).toContain("coderabbitai[bot]");
    expect(check.detail).not.toContain("alice");
    expect(check.fix).toContain("vercel[bot]");
  });

  it("passes when ignored is non-empty and unfiltered authors are normal human reviewers", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: ["linear"],
      sourceHasKnownBot: true,
      unfilteredAuthors: ["alice", "bob"],
    });
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("linear");
    expect(check.fix).toBeUndefined();
  });

  it("warns on GitHub App bot logins returned without a [bot] suffix such as github-actions", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: ["linear"],
      sourceHasKnownBot: true,
      unfilteredAuthors: ["alice", "github-actions"],
    });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("github-actions");
    expect(check.detail).not.toContain("alice");
    expect(check.fix).toContain("github-actions");
  });

  it("passes when there is nothing to filter and nothing was seen", () => {
    const check = checkRespondIgnoreAuthors({
      ignored: [],
      sourceHasKnownBot: false,
      unfilteredAuthors: [],
    });
    expect(check.status).toBe("pass");
    expect(check.fix).toBeUndefined();
  });
});

describe("checkPrompt external and release.prompt support", () => {
  it("accepts release.prompt and passes external prompts without requiring git commit", () => {
    const check = checkPrompt({
      field: "release.prompt",
      path: "prompts/release.md",
      exists: true,
      committed: false,
      external: true,
    });
    expect(check.id).toBe("prompt:release.prompt");
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("external config");
  });
});

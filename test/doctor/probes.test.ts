import { describe, expect, it } from "vitest";
import { claudeCodeConnector } from "../../src/agent/connectors/claude-code.js";
import { codexConnector } from "../../src/agent/connectors/codex.js";
import {
  agentProbeInvocation,
  claudeProbeInvocation,
  interpretClaudeProbe,
  probeClaudeAuth,
  probeGitHubAuth,
  probeLinearAuth,
} from "../../src/doctor/probes.js";

/**
 * Nothing here reaches a real container, `claude`, or the network: docker/claude
 * invocation is asserted as data (claudeProbeInvocation is pure), and the Linear
 * probe's fetch is always a fake passed in directly.
 */

describe("claudeProbeInvocation", () => {
  it("runs claude directly on the host for a non-container backend, forwarding only auth env", () => {
    const { command, execOptions } = claudeProbeInvocation({
      backendKind: "local-worktree",
      env: { ANTHROPIC_API_KEY: "sk-real", LINEAR_API_KEY: "unrelated", PATH: "/usr/bin" },
    });
    expect(command[0]).toBe("claude");
    expect(command).not.toContain("docker");
    expect(execOptions.env).toEqual({ ANTHROPIC_API_KEY: "sk-real" });
  });

  it("wraps claude in a disposable `docker run --rm` for the container backend without secrets in argv", () => {
    const { command, execOptions } = claudeProbeInvocation({
      backendKind: "container",
      image: "ghostrail-factory:local",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-real" },
    });
    expect(command).toEqual([
      "docker",
      "run",
      "--rm",
      "-e",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ghostrail-factory:local",
      "claude",
      "-p",
      expect.any(String),
      "--output-format",
      "json",
    ]);
    expect(command.join(" ")).not.toContain("oauth-real");
    expect(execOptions.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "oauth-real" });
  });

  it("falls back to the alpine:3 default image when the container backend has none configured", () => {
    const { command } = claudeProbeInvocation({ backendKind: "container", env: {} });
    expect(command).toContain("alpine:3");
  });

  it("never forwards a blank credential value, on either backend", () => {
    const local = claudeProbeInvocation({
      backendKind: "local-worktree",
      env: { ANTHROPIC_API_KEY: "   " },
    });
    expect(local.execOptions.env).toEqual({});

    const container = claudeProbeInvocation({
      backendKind: "container",
      env: { ANTHROPIC_API_KEY: "   " },
    });
    expect(container.command).not.toContain("-e");
    expect(container.execOptions.env).toEqual({});
  });

  it("applies claudeProfileDir for local-worktree (HOME, CLAUDE_CONFIG_DIR, --settings)", () => {
    const { command, execOptions } = claudeProbeInvocation({
      backendKind: "local-worktree",
      claudeProfileDir: "/tmp/ghostrail/claude",
      env: { ANTHROPIC_API_KEY: "sk-real" },
    });
    expect(command).toEqual([
      "claude",
      "-p",
      expect.any(String),
      "--output-format",
      "json",
      "--settings",
      "/tmp/ghostrail/claude/.claude/settings.json",
    ]);
    expect(execOptions.env).toEqual({
      ANTHROPIC_API_KEY: "sk-real",
      HOME: "/tmp/ghostrail/claude",
      CLAUDE_CONFIG_DIR: "/tmp/ghostrail/claude/.claude",
    });
  });

  it("builds a docker create invocation targeting /ghostrail-profile when claudeProfileDir is set", () => {
    const { command, execOptions } = claudeProbeInvocation({
      backendKind: "container",
      image: "ghostrail-factory:local",
      claudeProfileDir: "/tmp/ghostrail/claude",
      containerName: "probe-1",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-real" },
    });
    expect(command).toEqual([
      "docker",
      "create",
      "--name",
      "probe-1",
      "-e",
      "HOME=/ghostrail-profile",
      "-e",
      "CLAUDE_CONFIG_DIR=/ghostrail-profile/.claude",
      "-e",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ghostrail-factory:local",
      "claude",
      "-p",
      expect.any(String),
      "--output-format",
      "json",
      "--settings",
      "/ghostrail-profile/.claude/settings.json",
    ]);
    expect(command).not.toContain("-v");
    expect(execOptions.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "oauth-real" });
  });
});

describe("probeClaudeAuth container profile staging", () => {
  it("stages claudeProfileDir via docker create + docker cp + docker start -a and cleans up with docker rm -f", async () => {
    const calls: string[][] = [];
    const result = await probeClaudeAuth(
      {
        backendKind: "container",
        image: "ghostrail-factory:local",
        claudeProfileDir: "/host/profile",
        containerName: "probe-test",
        env: { ANTHROPIC_API_KEY: "sk-real" },
      },
      async (command) => {
        calls.push([...command]);
        return {
          exitCode: 0,
          stdout: '{"result":"ok"}',
          stderr: "",
          durationMs: 5,
          timedOut: false,
        };
      },
    );

    expect(result).toEqual({ kind: "ok" });
    expect(calls).toHaveLength(4);
    expect(calls[0]?.slice(0, 4)).toEqual(["docker", "create", "--name", "probe-test"]);
    expect(calls[1]).toEqual(["docker", "cp", "/host/profile/.", "probe-test:/ghostrail-profile"]);
    expect(calls[2]).toEqual(["docker", "start", "-a", "probe-test"]);
    expect(calls[3]).toEqual(["docker", "rm", "-f", "probe-test"]);
  });

  it("returns an error result instead of throwing when staging fails, and still removes the container", async () => {
    const calls: string[][] = [];
    const result = await probeClaudeAuth(
      {
        backendKind: "container",
        image: "ghostrail-factory:local",
        claudeProfileDir: "/host/missing",
        containerName: "probe-err",
        env: { ANTHROPIC_API_KEY: "sk-real" },
      },
      async (command) => {
        calls.push([...command]);
        if (command[1] === "cp") {
          throw new Error("ENOENT: /host/missing");
        }
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        };
      },
    );

    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toContain("could not stage Claude profile");
    expect(result.kind === "error" && result.message).toContain("ENOENT");
    expect(calls.map((c) => c[1])).toEqual(["create", "cp", "rm"]);
  });
});

describe("agentProbeInvocation", () => {
  it("passes container secrets via execOptions.env and emits -e KEY without values in argv", () => {
    const { command, execOptions } = agentProbeInvocation({
      connector: claudeCodeConnector,
      agent: { kind: "claude-code", prompt: "p.md", allowedTools: [] },
      backendKind: "container",
      image: "ghostrail-factory:local",
      env: {
        ANTHROPIC_API_KEY: "sk-ant-secret",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret",
        LINEAR_API_KEY: "lin-unrelated",
      },
    });
    expect(command.slice(0, 8)).toEqual([
      "docker",
      "run",
      "--rm",
      "-e",
      "ANTHROPIC_API_KEY",
      "-e",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ghostrail-factory:local",
    ]);
    expect(command.join(" ")).not.toContain("sk-ant-secret");
    expect(command.join(" ")).not.toContain("oauth-secret");
    expect(execOptions.env).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-secret",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret",
    });
  });

  it("omits -e and execOptions.env for container probes when no secrets are set", () => {
    const { command, execOptions } = agentProbeInvocation({
      connector: codexConnector,
      agent: { kind: "codex", prompt: "p.md", allowedTools: [] },
      backendKind: "container",
      image: "ghostrail-factory:local",
      env: { OPENAI_API_KEY: "   " },
    });
    expect(command).not.toContain("-e");
    expect(execOptions.env).toBeUndefined();
  });
});

describe("interpretClaudeProbe", () => {
  it("is ok on a clean exit", () => {
    const result = interpretClaudeProbe({
      exitCode: 0,
      stdout: '{"result":"ok"}',
      stderr: "",
      durationMs: 10,
      timedOut: false,
    });
    expect(result).toEqual({ kind: "ok" });
  });

  it("recognizes a 401 invalid bearer token in either stream", () => {
    const result = interpretClaudeProbe({
      exitCode: 1,
      stdout: "",
      stderr: "API Error: 401 Invalid bearer token",
      durationMs: 10,
      timedOut: false,
    });
    expect(result).toEqual({ kind: "invalid-token" });
  });

  it("falls back to a generic error for any other failure", () => {
    const result = interpretClaudeProbe({
      exitCode: 127,
      stdout: "",
      stderr: "claude: command not found",
      durationMs: 10,
      timedOut: false,
    });
    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toContain("command not found");
  });
});

describe("probeLinearAuth", () => {
  const OPTIONS = {
    apiKey: "lin_api_real",
    team: "TJ",
    eligible: { labels: ["ghostrail"] },
  };

  it("sends the real eligible-issues query, scoped to the configured team/project/filter", async () => {
    let sentBody: { query?: string; variables?: unknown } | undefined;
    const fetchImpl = (async (_url, init) => {
      sentBody = JSON.parse((init as { body: string }).body);
      return new Response(JSON.stringify({ data: { issues: { nodes: [] } } }), { status: 200 });
    }) as typeof fetch;

    await probeLinearAuth({ ...OPTIONS, project: "Factory" }, fetchImpl);

    expect(sentBody?.query).toContain("query EligibleIssues");
    expect(sentBody?.variables).toEqual({
      filter: {
        team: { key: { eq: "TJ" } },
        project: { name: { eq: "Factory" } },
        and: [{ labels: { some: { name: { eq: "ghostrail" } } } }],
      },
      first: 1,
    });
  });

  it('runs BOOTSTRAP_QUERY to resolve viewerId when eligible.assignee is "me"', async () => {
    const calls: { query: string; variables: Record<string, unknown> }[] = [];
    const fetchImpl = (async (_url, init) => {
      const parsed = JSON.parse((init as { body: string }).body) as {
        query: string;
        variables: Record<string, unknown>;
      };
      calls.push(parsed);
      if (parsed.query.includes("query Bootstrap")) {
        return new Response(
          JSON.stringify({ data: { viewer: { id: "viewer-42", email: "op@example.com" } } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: { issues: { nodes: [] } } }), { status: 200 });
    }) as typeof fetch;

    const result = await probeLinearAuth(
      { ...OPTIONS, eligible: { labels: ["ghostrail"], assignee: "me" } },
      fetchImpl,
    );

    expect(result).toEqual({ kind: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toContain("query Bootstrap");
    expect(calls[0]?.variables).toEqual({ teamKey: "TJ" });
    expect(calls[1]?.query).toContain("query EligibleIssues");
    expect(calls[1]?.variables).toEqual({
      filter: {
        team: { key: { eq: "TJ" } },
        assignee: { id: { eq: "viewer-42" } },
        and: [{ labels: { some: { name: { eq: "ghostrail" } } } }],
      },
      first: 1,
    });
  });

  it("is ok on a clean, error-free response", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ data: { issues: { nodes: [] } } }), {
        status: 200,
      })) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result).toEqual({ kind: "ok" });
  });

  it("is unauthorized on an HTTP 401", async () => {
    const fetchImpl = (async () => new Response("", { status: 401 })) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result).toEqual({ kind: "unauthorized" });
  });

  it("is unauthorized when the GraphQL body carries an auth-flavored error", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ errors: [{ message: "Authentication required" }] }), {
        status: 200,
      })) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result).toEqual({ kind: "unauthorized" });
  });

  it("is an error naming the failed field for an invalid document, not a bare status (TJ-1661)", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          errors: [{ message: 'Field "filter" is not defined by type "IssueFilter"' }],
        }),
        { status: 400 },
      )) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toContain('Field "filter" is not defined');
  });

  it("is a plain error for a non-auth GraphQL error", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ errors: [{ message: "rate limited" }] }), {
        status: 200,
      })) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toContain("rate limited");
  });

  it("is a plain error when the network call itself throws", async () => {
    const fetchImpl = (async () => {
      throw new Error("network unreachable");
    }) as typeof fetch;
    const result = await probeLinearAuth(OPTIONS, fetchImpl);
    expect(result).toEqual({ kind: "error", message: "network unreachable" });
  });
});

describe("probeGitHubAuth", () => {
  it("queries the configured repo issues endpoint with per_page=1", async () => {
    const calls: string[][] = [];
    const result = await probeGitHubAuth(
      {
        repoPath: "/repo",
        repoSlug: "acme/widgets",
        eligible: { state: "open", labels: ["factory"], assignee: "unassigned" },
        env: { GH_TOKEN: "ghp_secret_123" },
      },
      async (args) => {
        calls.push([...args]);
        return { exitCode: 0, stdout: "[]", stderr: "" };
      },
    );
    expect(result).toEqual({ kind: "ok" });
    expect(calls).toEqual([
      [
        "api",
        "repos/acme/widgets/issues?state=open&per_page=1&page=1&labels=factory&assignee=none",
      ],
    ]);
  });

  it("resolves viewer login before querying when eligible.assignee is me", async () => {
    const calls: string[][] = [];
    const result = await probeGitHubAuth(
      {
        repoPath: "/repo",
        repoSlug: "acme/widgets",
        eligible: { state: "open", labels: ["factory"], assignee: "me" },
        env: { GH_TOKEN: "ghp_secret_123" },
      },
      async (args) => {
        calls.push([...args]);
        if (args[1] === "user") return { exitCode: 0, stdout: "factory-bot\n", stderr: "" };
        return { exitCode: 0, stdout: "[]", stderr: "" };
      },
    );
    expect(result).toEqual({ kind: "ok" });
    expect(calls).toEqual([
      ["api", "user", "--jq", ".login"],
      [
        "api",
        "repos/acme/widgets/issues?state=open&per_page=1&page=1&labels=factory&assignee=factory-bot",
      ],
    ]);
  });

  it("classifies HTTP 401 / Bad credentials as unauthorized", async () => {
    const result = await probeGitHubAuth(
      {
        repoPath: "/repo",
        repoSlug: "acme/widgets",
        eligible: { labels: [] },
        env: { GH_TOKEN: "ghp_expired_token" },
      },
      async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "gh: Bad credentials (HTTP 401)",
      }),
    );
    expect(result).toEqual({ kind: "unauthorized" });
  });

  it("returns redacted error text on non-401 failures", async () => {
    const result = await probeGitHubAuth(
      {
        repoPath: "/repo",
        repoSlug: "acme/widgets",
        eligible: { labels: [] },
        env: { GH_TOKEN: "ghp_super_secret_token" },
      },
      async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "gh: Not Found (HTTP 404) using ghp_super_secret_token",
      }),
    );
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.message).toContain("HTTP 404");
      expect(result.message).not.toContain("ghp_super_secret_token");
    }
  });

  it("returns an error when viewer login cannot be resolved for assignee = me", async () => {
    const result = await probeGitHubAuth(
      {
        repoPath: "/repo",
        repoSlug: "acme/widgets",
        eligible: { labels: [], assignee: "me" },
        env: { GH_TOKEN: "ghp_valid" },
      },
      async () => ({ exitCode: 0, stdout: "   \n", stderr: "" }),
    );
    expect(result).toEqual({
      kind: "error",
      message: "could not resolve authenticated GitHub viewer login",
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  claudeProbeInvocation,
  interpretClaudeProbe,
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

  it("wraps claude in a disposable `docker run --rm` for the container backend", () => {
    const { command } = claudeProbeInvocation({
      backendKind: "container",
      image: "ghostrail-factory:local",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-real" },
    });
    expect(command).toEqual([
      "docker",
      "run",
      "--rm",
      "-e",
      "CLAUDE_CODE_OAUTH_TOKEN=oauth-real",
      "ghostrail-factory:local",
      "claude",
      "-p",
      expect.any(String),
      "--output-format",
      "json",
    ]);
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

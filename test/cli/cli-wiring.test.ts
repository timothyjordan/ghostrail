import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cmdBoard,
  cmdDashboard,
  cmdRelease,
  cmdRespond,
  cmdTriage,
} from "../../src/cli/commands.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

const MINIMAL_CONFIG = `
[factory]
name = "cli-wiring"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", unassigned = true }

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"
`;

const TRIAGE_CONFIG = `${MINIMAL_CONFIG}
[triage]
prompt = "prompts/triage.md"
eligible = { state = "Todo", label = "triage", unassigned = true }
`;

async function bindLoopbackPort(): Promise<{ server: Server; port: number }> {
  const server = createServer(() => {});
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("expected AddressInfo from listen(0, 127.0.0.1)"));
        return;
      }
      resolve(address.port);
    });
  });
  return { server, port };
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (server === undefined) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("CLI command config guards and wiring (TJ-2218)", () => {
  let repo: string;
  let globalDir: string;
  let squatter: Server | undefined;

  const baseEnv = (): Record<string, string | undefined> => ({
    GHOSTRAIL_HOME: globalDir,
    LINEAR_API_KEY: "lin_api_test_key",
  });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-cli-wiring-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-cli-wiring-home-"));
  });

  afterEach(async () => {
    await closeServer(squatter);
    squatter = undefined;
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("cmdRespond returns 1 with a clear message when [respond] is missing", async () => {
    await writeFile(join(repo, "ghostrail.toml"), MINIMAL_CONFIG, "utf8");
    const c = capture();
    const code = await cmdRespond([], c.streams, baseEnv(), repo);
    expect(code).toBe(1);
    expect(c.stderr()).toContain("no [respond] section in the config");
  });

  it("cmdRelease returns 1 with a clear message when [release] is missing", async () => {
    await writeFile(join(repo, "ghostrail.toml"), MINIMAL_CONFIG, "utf8");
    const c = capture();
    const code = await cmdRelease([], c.streams, baseEnv(), repo);
    expect(code).toBe(1);
    expect(c.stderr()).toContain("no [release] section in the config");
  });

  it("cmdTriage returns 1 when [triage] is missing", async () => {
    await writeFile(join(repo, "ghostrail.toml"), MINIMAL_CONFIG, "utf8");
    const c = capture();
    const code = await cmdTriage([], c.streams, baseEnv(), repo);
    expect(code).toBe(1);
    expect(c.stderr()).toContain("no [triage] section in the config");
  });

  it("cmdTriage returns 1 when LINEAR_API_KEY is not set", async () => {
    await writeFile(join(repo, "ghostrail.toml"), TRIAGE_CONFIG, "utf8");
    const c = capture();
    const code = await cmdTriage([], c.streams, { GHOSTRAIL_HOME: globalDir }, repo);
    expect(code).toBe(1);
    expect(c.stderr()).toContain("LINEAR_API_KEY is not set");
  });

  it("cmdDashboard warns on invalid --port and loads secrets.env into env", async () => {
    await mkdir(globalDir, { recursive: true });
    await writeFile(
      join(globalDir, "secrets.env"),
      "GH_TOKEN=ghp_from_global_secrets\nGHOSTRAIL_BOARD_TOKEN=board_secret\n",
      "utf8",
    );
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    // Non-loopback bind to an unassignable address fails immediately after parsing
    // flags and loading secrets, without leaving a running listener behind.
    const code = await cmdDashboard(
      ["--bind", "192.0.2.1", "--port", "not-a-port"],
      c.streams,
      env,
    );

    expect(code).toBe(1);
    expect(c.stderr()).toContain("ignoring --port: must be a whole number from 1 to 65535");
    expect(env.GH_TOKEN).toBe("ghp_from_global_secrets");
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("board_secret");
  });

  it("cmdDashboard reports a friendly EADDRINUSE error on an explicit busy port", async () => {
    const bound = await bindLoopbackPort();
    squatter = bound.server;
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdDashboard(["--port", String(bound.port)], c.streams, env);

    expect(code).toBe(1);
    expect(c.stderr()).toContain(`dashboard error: port ${bound.port} is already in use`);
  });

  it("cmdBoard loads global secrets.env and repo .ghostrail.env into env", async () => {
    await writeFile(
      join(globalDir, "secrets.env"),
      "GH_TOKEN=ghp_global\nGHOSTRAIL_BOARD_TOKEN=board_from_global\n",
      "utf8",
    );
    await writeFile(join(repo, ".ghostrail.env"), "GH_TOKEN=ghp_repo_override\n", "utf8");
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdBoard(["--bind", "192.0.2.1"], c.streams, env, repo);

    expect(code).toBe(1);
    expect(env.GH_TOKEN).toBe("ghp_repo_override");
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("board_from_global");
    expect(c.stderr()).toContain("warning: serving the board over plain HTTP on 192.0.2.1");
  });

  it("cmdBoard warns that off-loopback --no-token is read-only and refuses write routes", async () => {
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdBoard(["--bind", "192.0.2.1", "--no-token"], c.streams, env, repo);

    expect(code).toBe(1);
    expect(c.stderr()).toContain("serving the board unauthenticated (read-only) on 192.0.2.1");
    expect(c.stderr()).toContain("write routes are refused without a token");
  });

  it("cmdDashboard warns that off-loopback --no-token is read-only and refuses write routes", async () => {
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdDashboard(["--bind", "192.0.2.1", "--no-token"], c.streams, env);

    expect(code).toBe(1);
    expect(c.stderr()).toContain("serving the dashboard unauthenticated (read-only) on 192.0.2.1");
    expect(c.stderr()).toContain("write routes are refused without a token");
  });

  it("cmdDashboard emits a plain-HTTP warning when bound off loopback with a token", async () => {
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdDashboard(["--bind", "192.0.2.1", "--token", "secret"], c.streams, env);

    expect(code).toBe(1);
    expect(c.stderr()).toContain("warning: serving the dashboard over plain HTTP on 192.0.2.1");
  });

  it("cmdDashboard preserves pre-existing env.GHOSTRAIL_BOARD_TOKEN when secrets.env has a different token", async () => {
    await writeFile(
      join(globalDir, "secrets.env"),
      "GH_TOKEN=ghp_from_global\nGHOSTRAIL_BOARD_TOKEN=from_secrets\n",
      "utf8",
    );
    const env: Record<string, string | undefined> = {
      GHOSTRAIL_HOME: globalDir,
      GHOSTRAIL_BOARD_TOKEN: "from_unit",
    };
    const c = capture();

    const code = await cmdDashboard(["--bind", "192.0.2.1"], c.streams, env);

    expect(code).toBe(1);
    expect(env.GH_TOKEN).toBe("ghp_from_global");
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("from_unit");
    expect(c.stderr()).toContain("warning: serving the dashboard over plain HTTP on 192.0.2.1");
    expect(c.stderr()).not.toContain("a token is required");
  });

  it("cmdDashboard preserves pre-existing env.GHOSTRAIL_BOARD_TOKEN when secrets.env has a blank token", async () => {
    await writeFile(join(globalDir, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=\n", "utf8");
    const env: Record<string, string | undefined> = {
      GHOSTRAIL_HOME: globalDir,
      GHOSTRAIL_BOARD_TOKEN: "from_unit",
    };
    const c = capture();

    const code = await cmdDashboard(["--bind", "192.0.2.1"], c.streams, env);

    expect(code).toBe(1);
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("from_unit");
    expect(c.stderr()).toContain("warning: serving the dashboard over plain HTTP on 192.0.2.1");
    expect(c.stderr()).not.toContain("a token is required");
  });

  it("cmdDashboard falls back to secrets.env GHOSTRAIL_BOARD_TOKEN when env token is blank", async () => {
    await writeFile(join(globalDir, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from_secrets\n", "utf8");
    const env: Record<string, string | undefined> = {
      GHOSTRAIL_HOME: globalDir,
      GHOSTRAIL_BOARD_TOKEN: "   ",
    };
    const c = capture();

    const code = await cmdDashboard(["--bind", "192.0.2.1"], c.streams, env);

    expect(code).toBe(1);
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("from_secrets");
    expect(c.stderr()).toContain("warning: serving the dashboard over plain HTTP on 192.0.2.1");
  });

  it("cmdBoard preserves pre-existing env.GHOSTRAIL_BOARD_TOKEN over secrets.env and repo .ghostrail.env", async () => {
    await writeFile(join(globalDir, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=\n", "utf8");
    await writeFile(join(repo, ".ghostrail.env"), "GHOSTRAIL_BOARD_TOKEN=from_repo\n", "utf8");
    const env: Record<string, string | undefined> = {
      GHOSTRAIL_HOME: globalDir,
      GHOSTRAIL_BOARD_TOKEN: "from_shell",
    };
    const c = capture();

    const code = await cmdBoard(["--bind", "192.0.2.1"], c.streams, env, repo);

    expect(code).toBe(1);
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("from_shell");
    expect(c.stderr()).toContain("warning: serving the board over plain HTTP on 192.0.2.1");
    expect(c.stderr()).not.toContain("a token is required");
  });

  it("cmdDashboard -C <repo> serves single-repo mode and loads repo .ghostrail.env", async () => {
    await writeFile(
      join(globalDir, "secrets.env"),
      "GH_TOKEN=ghp_global\nGHOSTRAIL_BOARD_TOKEN=board_from_global\n",
      "utf8",
    );
    await writeFile(join(repo, ".ghostrail.env"), "GH_TOKEN=ghp_repo_override\n", "utf8");
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdDashboard(["-C", repo, "--bind", "192.0.2.1"], c.streams, env);

    expect(code).toBe(1);
    expect(env.GH_TOKEN).toBe("ghp_repo_override");
    expect(env.GHOSTRAIL_BOARD_TOKEN).toBe("board_from_global");
    expect(c.stderr()).toContain("warning: serving the dashboard over plain HTTP on 192.0.2.1");
  });

  it("cmdDashboard --repo <repo> warns that off-loopback --no-token is read-only", async () => {
    const env: Record<string, string | undefined> = { GHOSTRAIL_HOME: globalDir };
    const c = capture();

    const code = await cmdDashboard(
      ["--repo", repo, "--bind", "192.0.2.1", "--no-token"],
      c.streams,
      env,
    );

    expect(code).toBe(1);
    expect(c.stderr()).toContain("serving the dashboard unauthenticated (read-only) on 192.0.2.1");
    expect(c.stderr()).toContain("write routes are refused without a token");
  });
});

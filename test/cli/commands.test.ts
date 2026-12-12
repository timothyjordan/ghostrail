import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdRun, cmdTriage } from "../../src/cli/commands.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

const VALID_CONFIG = `
[factory]
name = "f"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", unassigned = true }

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"
`;

const VALID_TRIAGE_LINEAR_CONFIG = `
${VALID_CONFIG}
[triage]
prompt = "prompts/triage.md"
eligible = { state = "Backlog", label = "triage" }
`;

describe("cmdRun error paths", () => {
  let repo: string;
  let globalDir: string;

  /**
   * An env that cannot reach the operator's real `~/.config/ghostrail/secrets.env`.
   *
   * `cmdRun` applies that file over whatever env it is handed, so a bare `{}` is
   * not empty on a machine where `ghostrail secrets` has been set up: the real
   * LINEAR_API_KEY lands in it, the key check passes, and the loop runs for
   * real against live Linear, claiming and resetting an actual issue. Pointing
   * GHOSTRAIL_HOME at an empty directory keeps the test hermetic.
   */
  const env = (): Record<string, string> => ({ GHOSTRAIL_HOME: globalDir });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-cli-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-cli-home-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("returns 1 when the config file is missing", async () => {
    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), join(repo, "does-not-exist"));
    expect(code).toBe(1);
    expect(err.join("")).toContain("cannot read config file");
  });

  it("returns 1 and reports config errors for invalid config", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "not = = valid [[[");
    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), repo);
    expect(code).toBe(1);
    expect(err.join("")).toContain("config error");
  });

  it("returns 1 when LINEAR_API_KEY is not set", async () => {
    await writeFile(join(repo, "ghostrail.toml"), VALID_CONFIG);
    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), repo);
    expect(code).toBe(1);
    expect(err.join("")).toContain("LINEAR_API_KEY is not set");
  });

  it("requires LINEAR_API_KEY for cmdTriage when source.kind is linear", async () => {
    await writeFile(join(repo, "ghostrail.toml"), VALID_TRIAGE_LINEAR_CONFIG);
    const { streams, err } = capture();
    const code = await cmdTriage([], streams, env(), repo);
    expect(code).toBe(1);
    expect(err.join("")).toContain("LINEAR_API_KEY is not set");
  });

  it("allows cmdTriage without LINEAR_API_KEY for github-issues and forwards resolved repoSlug", async () => {
    const { spawnSync } = await import("node:child_process");
    const { chmod, mkdir, readFile } = await import("node:fs/promises");

    const git = (...args: string[]) => {
      const res = spawnSync("git", args, { cwd: repo });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
    };
    git("init", "--quiet");
    git("remote", "add", "origin", "https://github.com/acme/widgets.git");

    const binDir = join(globalDir, "bin");
    const logPath = join(globalDir, "gh-calls.log");
    await mkdir(binDir, { recursive: true });
    const fakeGh = join(binDir, "gh");
    await writeFile(
      fakeGh,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logPath}"\nprintf '[]\\n'\n`,
      "utf8",
    );
    await chmod(fakeGh, 0o755);

    await writeFile(
      join(repo, "ghostrail.toml"),
      `
[factory]
name = "gh-triage"

[source]
kind = "github-issues"
eligible = { state = "open", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"

[triage]
prompt = "prompts/triage.md"
eligible = { state = "open", label = "triage", assignee = "unassigned" }
`,
      "utf8",
    );

    const { streams, out, err } = capture();
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    let code: number;
    try {
      code = await cmdTriage([], streams, env(), repo);
    } finally {
      if (prevPath === undefined) Reflect.deleteProperty(process.env, "PATH");
      else process.env.PATH = prevPath;
    }

    expect(code).toBe(0);
    expect(err.join("")).not.toContain("LINEAR_API_KEY is not set");
    expect(JSON.parse(out.at(-1) ?? "")).toEqual({ lockAcquired: true, results: [] });

    const logged = await readFile(logPath, "utf8");
    expect(logged).toContain("api repos/acme/widgets/issues?");
  });
});

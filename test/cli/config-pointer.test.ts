// Integration tests for resolving `ghostrail.toml` through a repo's
// `.ghostrail-config` pointer file, from specs/greenroom-compatibility.spec.md.
// `cmdRun` is used as the harness because it exercises the same
// `loadConfig`/`configPathForFlags` path every command does; these tests never
// reach LINEAR_API_KEY's check, which is exactly the observable proof the
// config was found and parsed.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdRun } from "../../src/cli/commands.js";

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

describe("resolving ghostrail.toml through .ghostrail-config", () => {
  let repo: string;
  let globalDir: string;
  let greenroomDir: string;

  const env = (): Record<string, string> => ({ GHOSTRAIL_HOME: globalDir });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-pointer-repo-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-pointer-home-"));
    greenroomDir = await mkdtemp(join(tmpdir(), "ghostrail-pointer-greenroom-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
    await rm(greenroomDir, { recursive: true, force: true });
  });

  it("follows the pointer when the repo has no ghostrail.toml of its own", async () => {
    await writeFile(join(greenroomDir, "ghostrail.toml"), VALID_CONFIG);
    await writeFile(join(repo, ".ghostrail-config"), `${greenroomDir}\n`);

    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), repo);

    // Config was found and parsed; the run stops at the next real gap.
    expect(err.join("")).not.toContain("cannot read config file");
    expect(err.join("")).not.toContain("config error");
    expect(err.join("")).toContain("LINEAR_API_KEY is not set");
    expect(code).toBe(1);
  });

  it("prefers the repo's own ghostrail.toml over the pointer when both exist", async () => {
    await writeFile(join(greenroomDir, "ghostrail.toml"), "not = = valid [[[");
    await writeFile(join(repo, ".ghostrail-config"), `${greenroomDir}\n`);
    await writeFile(join(repo, "ghostrail.toml"), VALID_CONFIG);

    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), repo);

    expect(err.join("")).toContain("LINEAR_API_KEY is not set");
    expect(code).toBe(1);
  });

  it("does not consult the pointer for an explicit --config that does not exist", async () => {
    await writeFile(join(greenroomDir, "ghostrail.toml"), VALID_CONFIG);
    await writeFile(join(repo, ".ghostrail-config"), `${greenroomDir}\n`);

    const { streams, err } = capture();
    const code = await cmdRun(["--config", "elsewhere.toml"], streams, env(), repo);

    expect(code).toBe(1);
    expect(err.join("")).toContain("cannot read config file");
  });

  it("falls through to the usual error when the pointer names a directory with no config", async () => {
    await mkdir(greenroomDir, { recursive: true });
    await writeFile(join(repo, ".ghostrail-config"), `${greenroomDir}\n`);

    const { streams, err } = capture();
    const code = await cmdRun([], streams, env(), repo);

    expect(code).toBe(1);
    expect(err.join("")).toContain("cannot read config file");
  });
});

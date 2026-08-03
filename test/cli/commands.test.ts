import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
project = "TJ"
eligible = { state = "Todo", label = "factory", unassigned = true }

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"
`;

describe("cmdRun error paths", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-cli-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("returns 1 when the config file is missing", async () => {
    const { streams, err } = capture();
    const code = await cmdRun([], streams, {}, join(repo, "does-not-exist"));
    expect(code).toBe(1);
    expect(err.join("")).toContain("cannot read config file");
  });

  it("returns 1 and reports config errors for invalid config", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "not = = valid [[[");
    const { streams, err } = capture();
    const code = await cmdRun([], streams, {}, repo);
    expect(code).toBe(1);
    expect(err.join("")).toContain("config error");
  });

  it("returns 1 when LINEAR_API_KEY is not set", async () => {
    await writeFile(join(repo, "ghostrail.toml"), VALID_CONFIG);
    const { streams, err } = capture();
    const code = await cmdRun([], streams, {}, repo);
    expect(code).toBe(1);
    expect(err.join("")).toContain("LINEAR_API_KEY is not set");
  });
});

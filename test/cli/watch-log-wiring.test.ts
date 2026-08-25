// Regression tests for TJ-1682, from specs/dashboard-log.spec.md.
//
// The log section shipped empty in 0.21.0 because `watch` built its persisting
// logger *after* `prepareLoop` had already built the loop deps around a plain
// one. Everything the loop actually narrates goes through the deps' logger, so
// the persisting copy only ever saw pause, resume, and a thrown tick, and a
// healthy loop wrote nothing at all.
//
// `appendLog` and `readLog` were both covered in isolation and both passed, so
// what needs asserting here is the wiring: that the logger the deps are built
// with is the one that persists.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareLoop } from "../../src/cli/commands.js";
import { appendLog, readLog } from "../../src/loop/tick-log.js";
import { makeTestRepo } from "../support/repo.js";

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

describe("the logger the loop deps are built with", () => {
  let repo: string;
  let globalDir: string;

  // GHOSTRAIL_HOME points at an empty directory so the operator's real
  // secrets.env cannot leak a live LINEAR_API_KEY into these tests, the same
  // precaution test/cli/commands.test.ts takes.
  const env = (): Record<string, string> => ({
    GHOSTRAIL_HOME: globalDir,
    LINEAR_API_KEY: "test-key-not-real",
  });

  beforeEach(async () => {
    repo = await makeTestRepo();
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-watchlog-home-"));
    await writeFile(join(repo, "ghostrail.toml"), VALID_CONFIG, "utf8");
    await mkdir(join(repo, "prompts"), { recursive: true });
    await writeFile(join(repo, "prompts", "fix.md"), "do the thing", "utf8");
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("is the very logger handed to the loop deps, not a separate one", async () => {
    const { streams } = capture();
    const setup = await prepareLoop({ config: "ghostrail.toml", repo }, streams, env());
    expect(setup).toBeDefined();

    // The one identity the bug broke. `watch` narrates through `setup.logger`;
    // the engine narrates through `setup.ctx.logger`. If those are ever two
    // different objects again, only one of them can be the persisting one.
    expect(setup?.logger).toBe(setup?.ctx.logger);
  });

  it("persists what the loop narrates when watch supplies its factory", async () => {
    const { streams } = capture();
    const setup = await prepareLoop(
      { config: "ghostrail.toml", repo },
      streams,
      env(),
      // Exactly what cmdWatch passes.
      (dir) => ({
        info: (m: string) => {
          void appendLog(dir, m);
        },
        warn: (m: string) => {
          void appendLog(dir, `WARN ${m}`);
        },
      }),
    );
    expect(setup).toBeDefined();
    if (setup === undefined) return;

    // Narrate the way the engine does: through the deps' logger.
    setup.ctx.logger?.info("fix: discovered 0 item(s), taking 0");
    await new Promise((resolve) => setTimeout(resolve, 50));

    const page = await readLog(setup.stateDir, 100);
    expect(page.total).toBeGreaterThan(0);
    expect(page.lines.join("\n")).toContain("fix: discovered 0 item(s), taking 0");
  });

  it("writes no log at all under the default factory, which is what `run` gets", async () => {
    const { streams } = capture();
    const setup = await prepareLoop({ config: "ghostrail.toml", repo }, streams, env());
    expect(setup).toBeDefined();
    if (setup === undefined) return;

    setup.ctx.logger?.info("fix: discovered 0 item(s), taking 0");
    await new Promise((resolve) => setTimeout(resolve, 50));

    // `ghostrail run` is a single tick that exits; only the watch loop is what
    // the dashboard's log section is about (specs/dashboard-log.spec.md).
    const page = await readLog(setup.stateDir, 100);
    expect(page.total).toBe(0);
  });
});

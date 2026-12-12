import { mkdtemp, rm } from "node:fs/promises";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BOARD_PORT, PORT_FALLBACK_ATTEMPTS } from "../../src/board/port.js";
import { run } from "../../src/cli.js";
import { cmdBoard } from "../../src/cli/commands.js";
import { COMMANDS } from "../../src/commands/help.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/board-port-and-help.spec.md, "Binding behavior" (Part 1) and
 * "Command behavior" (Part 2). The oracle is those sections, not the
 * implementation: these tests were written without reading src/cli.ts,
 * src/cli/commands.ts, src/board/port.ts, or src/commands/help.ts.
 *
 * Everything the assertions compare against is derived from COMMANDS and
 * DEFAULT_BOARD_PORT / PORT_FALLBACK_ATTEMPTS, so a command added later is
 * covered without editing this file.
 */

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    stdout: () => out.join(""),
    stderr: () => err.join(""),
    all: () => out.join("") + err.join(""),
  };
}

/**
 * The error shapes this CLI uses when a command actually runs and cannot find
 * or parse a config (see test/cli/commands.test.ts). `<command> --help` must
 * never produce one of these, because producing one proves the command ran.
 */
const CONFIG_ERROR = /cannot read config|config error/i;

/** Every rendered option line across every command, deduped and trimmed. */
const OPTION_LINES = [
  ...new Set(
    COMMANDS.flatMap((command) => command.options)
      .map((line) => line.trim())
      // A very short fragment (a bare `-h`) is not distinctive enough to prove
      // an option line leaked into the overview, so only the rendered lines
      // that carry a description are used as evidence.
      .filter((line) => line.length >= 8 && /\s/.test(line)),
  ),
];

/** `help <name>` has its own argument, so `help --help` is not this shape. */
const HELPABLE = COMMANDS.filter((command) => command.name !== "help");

/** Everything the overview must show, per "renderHelp". */
function expectOverview(text: string): void {
  const lines = text.split("\n").map((line) => line.trim());
  for (const command of COMMANDS) {
    const shown = lines.some(
      (line) => line.startsWith(command.name) && line.includes(command.summary.trim()),
    );
    expect(shown, `overview is missing a line for "${command.name}"`).toBe(true);
  }
}

describe("help dispatch", () => {
  let originalCwd: string;
  let sandbox: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    sandbox = await mkdtemp(join(tmpdir(), "ghostrail-help-"));
    // No config lives here. If a `--help` invocation were to actually run the
    // command, it would fail loudly on the missing config instead of doing
    // work against the real repo.
    process.chdir(sandbox);
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(sandbox, { recursive: true, force: true });
  });

  it("has commands to describe", () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
    for (const command of COMMANDS) {
      expect(command.name).not.toBe("");
      expect(command.detail.trim()).not.toBe("");
    }
    expect(new Set(COMMANDS.map((c) => c.name)).size).toBe(COMMANDS.length);
  });

  it("prints the overview for no arguments and exits 0", async () => {
    const c = capture();
    const code = await run([], c.streams);

    expect(code).toBe(0);
    expectOverview(c.stdout());
    expect(c.stdout()).toMatch(/\d+\.\d+\.\d+/);
    expect(c.stdout()).toContain("help <command>");
  });

  it("prints the same overview for `help` and exits 0", async () => {
    const bare = capture();
    const explicit = capture();

    expect(await run([], bare.streams)).toBe(0);
    expect(await run(["help"], explicit.streams)).toBe(0);

    expectOverview(explicit.stdout());
    expect(explicit.stdout()).toBe(bare.stdout());
  });

  it("keeps every per-command option line out of the overview", async () => {
    // Guard against a vacuous assertion: some command must declare options.
    expect(OPTION_LINES.length).toBeGreaterThan(0);

    for (const argv of [[], ["help"]]) {
      const c = capture();
      expect(await run(argv, c.streams)).toBe(0);
      for (const line of OPTION_LINES) {
        expect(c.stdout(), `overview leaked an option line: ${line}`).not.toContain(line);
      }
    }
  });

  for (const command of COMMANDS) {
    it(`prints the topic page for \`help ${command.name}\` and exits 0`, async () => {
      const c = capture();
      const code = await run(["help", command.name], c.streams);

      expect(code).toBe(0);
      expect(c.stdout()).toContain(command.detail.trim());
      expect(c.stdout()).toContain(command.usage.trim());
      for (const option of command.options) {
        expect(c.stdout()).toContain(option.trim());
      }
    });
  }

  it("reports an unknown topic, still prints the overview, and exits 1", async () => {
    const c = capture();
    const code = await run(["help", "bogus"], c.streams);

    expect(code).toBe(1);
    expect(c.stderr()).toContain("bogus");
    expectOverview(c.all());
  });

  it("treats a topic lookup as case sensitive", async () => {
    const first = at(COMMANDS, 0);
    const shouted = first.name.toUpperCase();
    // Skip the (unlikely) case of a name with no lowercase letters to shout.
    if (shouted === first.name) return;

    const c = capture();
    const code = await run(["help", shouted], c.streams);

    expect(code).toBe(1);
    expect(c.stderr()).toContain(shouted);
  });

  it("does report a config error when a command really runs (probe control)", async () => {
    const c = capture();
    const code = await run(["run"], c.streams);

    // This is what a command doing work in an empty directory looks like. It is
    // the sentinel the `--help` tests below assert the absence of, so if this
    // ever stops holding those tests have gone quiet and need rethinking.
    expect(code).toBe(1);
    expect(c.stderr()).toMatch(CONFIG_ERROR);
  });

  for (const command of HELPABLE) {
    for (const flag of ["--help", "-h"]) {
      it(`prints the topic page for \`${command.name} ${flag}\` without running the command`, async () => {
        const c = capture();
        const code = await run([command.name, flag], c.streams);

        expect(code).toBe(0);
        // It is the topic page, not the overview or a stub.
        expect(c.all()).toContain(command.detail.trim());
        expect(c.all()).toContain(command.usage.trim());
        // And the command never ran: a tick in this empty directory would have
        // failed on the missing config.
        expect(c.stderr()).not.toMatch(CONFIG_ERROR);
      }, 15000);
    }
  }

  it("lists dashboard in the overview and hides board as a compatibility alias", async () => {
    const c = capture();
    expect(await run([], c.streams)).toBe(0);
    expect(COMMANDS.some((cmd) => cmd.name === "dashboard")).toBe(true);
    expect(COMMANDS.some((cmd) => cmd.name === "board")).toBe(false);
    expect(c.stdout()).not.toMatch(/^\s+board\s/m);
  });

  it("routes `help board` and `board --help` to the dashboard topic without running a server", async () => {
    const dashboardCmd = COMMANDS.find((cmd) => cmd.name === "dashboard");
    expect(dashboardCmd).toBeDefined();

    for (const argv of [
      ["help", "board"],
      ["board", "--help"],
      ["board", "-h"],
    ]) {
      const c = capture();
      const code = await run(argv, c.streams);
      expect(code).toBe(0);
      expect(c.stdout()).toContain(dashboardCmd?.usage.trim() ?? "");
      expect(c.stdout()).toContain("-C, --repo <path>");
      expect(c.stderr()).toBe("");
    }
  });
});

describe("board port binding", () => {
  let sandbox: string;
  let squatter: Server | undefined;
  let busyPort = 0;

  beforeEach(async () => {
    sandbox = await mkdtemp(join(tmpdir(), "ghostrail-board-"));
    const server = createServer(() => {});
    squatter = server;
    // Port 0 lets the OS pick, so nothing here depends on a fixed number. No
    // host argument means every interface, so the board collides on whatever
    // address it defaults to.
    busyPort = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, () => {
        const address = server.address();
        if (address === null || typeof address === "string") {
          reject(new Error("expected an AddressInfo from listen(0)"));
          return;
        }
        resolve(address.port);
      });
    });
  });

  afterEach(async () => {
    const server = squatter;
    squatter = undefined;
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    await rm(sandbox, { recursive: true, force: true });
  });

  for (const flag of ["--port", "-p"]) {
    it(`fails with an error naming the busy port given by ${flag}`, async () => {
      const c = capture();
      const code = await cmdBoard([flag, String(busyPort)], c.streams, {}, sandbox);

      expect(code).toBe(1);
      expect(c.stderr()).toContain(String(busyPort));
      expect(c.stderr()).toMatch(/in use/i);
    }, 15000);
  }

  it("never moves an explicitly named port to a different one", async () => {
    const c = capture();
    const code = await cmdBoard(["--port", String(busyPort)], c.streams, {}, sandbox);

    expect(code).toBe(1);
    // A named port is named because something depends on it. Nothing may
    // suggest the board is listening somewhere else instead.
    for (let offset = 1; offset <= 3; offset += 1) {
      expect(c.all()).not.toContain(String(busyPort + offset));
    }
  });

  it("surfaces a non-EADDRINUSE bind error immediately instead of retrying", async () => {
    // 192.0.2.1 is TEST-NET-1: assignable to no interface here, so binding it
    // yields EADDRNOTAVAIL rather than EADDRINUSE. A token comes along because a
    // non-loopback bind requires one; without it the board refuses before it
    // ever reaches a bind, which would make this test prove nothing.
    const c = capture();
    const started = Date.now();
    const code = await cmdBoard(
      ["--bind", "192.0.2.1", "--token", "test-token"],
      c.streams,
      {},
      sandbox,
    );
    const elapsed = Date.now() - started;

    expect(code).toBe(1);
    // The failure is a bind failure, not the pre-bind token refusal.
    expect(c.stderr()).toMatch(/EADDRNOTAVAIL|address|bind/i);
    expect(c.stderr()).not.toMatch(/token/i);
    // Not the busy-port story, and not the exhausted-range story: it walked no
    // candidates, so the last port in the fallback window is never named.
    expect(c.stderr()).not.toMatch(/in use/i);
    expect(c.stderr()).not.toContain(String(DEFAULT_BOARD_PORT + PORT_FALLBACK_ATTEMPTS - 1));
    expect(elapsed).toBeLessThan(5000);
  }, 15000);
});

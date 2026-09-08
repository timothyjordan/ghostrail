import { describe, expect, it } from "vitest";

import { KILLED_BY_SIGNAL, spawnCollect } from "../../src/backend/proc.js";

/**
 * Adversarial tests for `spawnCollect`, written against the spec only.
 *
 * Spec summary under test:
 * - Never rejects; always resolves an ExecResult.
 * - Clean exit -> that exit code, its output, no `signal`, `timedOut` false.
 * - Non-zero exit -> that exact status, no `signal`, `timedOut` false.
 * - Signal death -> non-zero exit code of `128 + signum` (SIGKILL 137,
 *   SIGTERM 143), `signal` names the signal, stderr carries a line naming it,
 *   and `timedOut` stays false.
 * - Timeout -> `timedOut: true`, exit code 124, and `signal` absent.
 * - Spawn failure -> non-zero exit code with the error text on stderr.
 */

/** A shell one-liner run through `sh -c`, kept fast on purpose. */
function sh(script: string): readonly string[] {
  return ["sh", "-c", script];
}

/** True when the field is genuinely absent (undefined or not present). */
function hasNoSignal(result: { signal?: string }): boolean {
  return result.signal === undefined;
}

describe("spawnCollect: clean exits", () => {
  it("resolves exit code 0 for a command that exits cleanly", async () => {
    const result = await spawnCollect(sh("exit 0"));

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(hasNoSignal(result)).toBe(true);
  });

  it("collects the output a cleanly exiting command wrote", async () => {
    const result = await spawnCollect(sh("echo hello-stdout; exit 0"));

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("hello-stdout");
  });

  it("collects stdout and stderr separately", async () => {
    const result = await spawnCollect(sh("echo only-out; echo only-err >&2; exit 0"));

    expect(result.stdout).toContain("only-out");
    expect(result.stdout).not.toContain("only-err");
    expect(result.stderr).toContain("only-err");
    expect(result.stderr).not.toContain("only-out");
  });

  it("reports a non-negative durationMs", async () => {
    const result = await spawnCollect(sh("exit 0"));

    expect(typeof result.durationMs).toBe("number");
    expect(Number.isFinite(result.durationMs)).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("must not set timedOut for a command that ended cleanly on its own", async () => {
    const result = await spawnCollect(sh("exit 0"), { timeoutMs: 5_000 });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(hasNoSignal(result)).toBe(true);
  });
});

describe("spawnCollect: non-zero exits", () => {
  it.each([1, 2, 3, 42, 126, 127, 255])("resolves the exact non-zero status %i", async (code) => {
    const result = await spawnCollect(sh(`exit ${code}`));

    expect(result.exitCode).toBe(code);
    expect(result.timedOut).toBe(false);
    expect(hasNoSignal(result)).toBe(true);
  });

  it("keeps the output written before a non-zero exit", async () => {
    const result = await spawnCollect(sh("echo before-failure; echo why >&2; exit 7"));

    expect(result.exitCode).toBe(7);
    expect(result.stdout).toContain("before-failure");
    expect(result.stderr).toContain("why");
  });

  it("must not set timedOut for a command that failed on its own", async () => {
    const result = await spawnCollect(sh("exit 9"), { timeoutMs: 5_000 });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(9);
  });
});

describe("spawnCollect: signal deaths", () => {
  it("must not report a SIGKILL death as exit code 0", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"));

    expect(result.exitCode).not.toBe(0);
  });

  it("reports 128 + signum for SIGKILL (137)", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"));

    expect(result.exitCode).toBe(137);
  });

  it("names SIGKILL in the signal field", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"));

    expect(result.signal).toBe("SIGKILL");
  });

  it("reports 128 + signum for SIGTERM (143) and names it", async () => {
    const result = await spawnCollect(sh("kill -TERM $$"));

    expect(result.exitCode).toBe(143);
    expect(result.signal).toBe("SIGTERM");
  });

  it("must not leave stderr empty when a signal killed a silent command", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"));

    expect(result.stderr).not.toBe("");
    expect(result.stderr.trim().length).toBeGreaterThan(0);
  });

  it("carries a stderr line naming the signal that killed the command", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"));

    expect(result.stderr).toContain(KILLED_BY_SIGNAL);
    expect(result.stderr).toContain("SIGKILL");
  });

  it("carries a stderr line naming SIGTERM for a SIGTERM death", async () => {
    const result = await spawnCollect(sh("kill -TERM $$"));

    expect(result.stderr).toContain(KILLED_BY_SIGNAL);
    expect(result.stderr).toContain("SIGTERM");
  });

  it("must not set timedOut for a signal that came from elsewhere", async () => {
    const result = await spawnCollect(sh("kill -KILL $$"), {
      timeoutMs: 10_000,
    });

    expect(result.timedOut).toBe(false);
    expect(result.signal).toBe("SIGKILL");
    expect(result.exitCode).toBe(137);
  });

  it("is distinguishable from a quiet clean exit that printed nothing", async () => {
    const killed = await spawnCollect(sh("kill -KILL $$"));
    const quiet = await spawnCollect(sh("exit 0"));

    expect(killed.exitCode).not.toBe(quiet.exitCode);
    expect(killed.signal).toBe("SIGKILL");
    expect(hasNoSignal(quiet)).toBe(true);
    expect(killed.stderr).not.toBe(quiet.stderr);
  });

  it("keeps output written before the signal arrived", async () => {
    const result = await spawnCollect(sh("echo said-something; kill -KILL $$"));

    expect(result.stdout).toContain("said-something");
    expect(result.signal).toBe("SIGKILL");
    expect(result.exitCode).toBe(137);
  });
});

describe("spawnCollect: timeouts", () => {
  it("resolves timedOut true with exit code 124 when the command overruns", async () => {
    const result = await spawnCollect(sh("sleep 5"), { timeoutMs: 150 });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
  }, 20_000);

  it("must not report a timeout as a signal death", async () => {
    const result = await spawnCollect(sh("sleep 5"), { timeoutMs: 150 });

    expect(hasNoSignal(result)).toBe(true);
  }, 20_000);

  it("does not wait for the whole command when it times out", async () => {
    const started = Date.now();
    const result = await spawnCollect(sh("sleep 10"), { timeoutMs: 150 });
    const elapsed = Date.now() - started;

    expect(result.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(5_000);
  }, 20_000);

  it("keeps output written before the timeout fired", async () => {
    const result = await spawnCollect(sh("echo early-line; sleep 5"), {
      timeoutMs: 300,
    });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    expect(result.stdout).toContain("early-line");
  }, 20_000);

  it("does not time out a command that finishes just inside the budget", async () => {
    const result = await spawnCollect(sh("exit 0"), { timeoutMs: 3_000 });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(hasNoSignal(result)).toBe(true);
  }, 20_000);
});

describe("spawnCollect: never rejects", () => {
  it("resolves rather than rejects for a command that does not exist", async () => {
    const result = await spawnCollect(["ghostrail-definitely-not-a-real-command-9f3a2b"]);

    expect(result).toBeDefined();
    expect(typeof result.exitCode).toBe("number");
  });

  it("reports an unspawnable command as a non-zero exit with error text on stderr", async () => {
    const result = await spawnCollect(["ghostrail-definitely-not-a-real-command-9f3a2b"]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.trim().length).toBeGreaterThan(0);
  });

  it("must not set timedOut for a command that could not be spawned", async () => {
    const result = await spawnCollect(["ghostrail-definitely-not-a-real-command-9f3a2b"], {
      timeoutMs: 5_000,
    });

    expect(result.timedOut).toBe(false);
  });

  it("resolves for every ending shape without rejecting", async () => {
    const settled = await Promise.allSettled([
      spawnCollect(sh("exit 0")),
      spawnCollect(sh("exit 5")),
      spawnCollect(sh("kill -KILL $$")),
      spawnCollect(sh("sleep 5"), { timeoutMs: 150 }),
      spawnCollect(["ghostrail-definitely-not-a-real-command-9f3a2b"]),
    ]);

    for (const outcome of settled) {
      expect(outcome.status).toBe("fulfilled");
    }
  }, 20_000);
});

describe("spawnCollect: streamed lines", () => {
  it("delivers each complete output line to onLog as it arrives", async () => {
    const seen: Array<{ stream: string; text: string }> = [];

    const result = await spawnCollect(sh("echo one; echo two; echo err >&2"), {
      onLog: (line) => {
        seen.push({ stream: line.stream, text: line.text });
      },
    });

    expect(result.exitCode).toBe(0);
    expect(seen).toContainEqual({ stream: "stdout", text: "one" });
    expect(seen).toContainEqual({ stream: "stdout", text: "two" });
    expect(seen).toContainEqual({ stream: "stderr", text: "err" });
  });

  it("still resolves normally when no onLog is given", async () => {
    const result = await spawnCollect(sh("echo quiet-ok"));

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("quiet-ok");
  });
});

describe("spawnCollect: environment", () => {
  it("passes extra environment variables to the command", async () => {
    const result = await spawnCollect(sh('printf "%s" "$TBP_MARKER"'), {
      env: { TBP_MARKER: "marker-value-123" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("marker-value-123");
  });
});

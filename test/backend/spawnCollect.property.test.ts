import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { KILLED_BY_SIGNAL, spawnCollect } from "../../src/backend/proc.js";

/**
 * Property tests for `spawnCollect`, derived only from its spec:
 *
 * - a clean exit resolves with that exit code and the output it wrote
 * - a non-zero exit resolves with that exact status
 * - a signal death is never a clean exit: `128 + signum`, a `signal` field, and
 *   a stderr line naming the signal
 * - a timeout resolves with `timedOut: true`, exit code 124, and no `signal`
 * - `signal` is absent for every ending that is not a signal death
 * - it resolves rather than rejects in every case
 *
 * Every property is seeded (seed 42) so runs are reproducible, and `numRuns`
 * stays small because each run spawns a real child process.
 */

const SEED = 42;

/** POSIX signal numbers, for the shell's `128 + signum` convention. */
const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGALRM: 14,
  SIGTERM: 15,
};

const FATAL_SIGNALS = Object.keys(SIGNAL_NUMBERS);

/**
 * The signal's number, failing loudly on a name this table does not carry.
 * The lookup is only typed as possibly-absent; a miss would otherwise compare
 * the exit code against NaN and pass nothing meaningful.
 */
function signalNumber(signal: string): number {
  const number = SIGNAL_NUMBERS[signal];
  if (number === undefined) throw new Error(`no number for ${signal}`);
  return number;
}

/** Build a `sh -c` command, so cases stay POSIX and fast. */
const sh = (script: string): readonly string[] => ["sh", "-c", script];

/** A short, shell-safe token built from a number, so no quoting is needed. */
const token = (n: number): string => `tok${n}`;

describe("spawnCollect (property)", () => {
  it("resolves with the exact status of a command that exits on its own", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 255 }), async (status) => {
        const result = await spawnCollect(sh(`exit ${status}`));

        expect(result.exitCode).toBe(status);
        expect(result.timedOut).toBe(false);
        expect(result.signal).toBeUndefined();
      }),
      { seed: SEED, numRuns: 10 },
    );
  }, 60_000);

  it("reports exit code 0 only for a command that really exited 0", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 255 }), async (status) => {
        const clean = await spawnCollect(sh("exit 0"));
        expect(clean.exitCode).toBe(0);

        const failed = await spawnCollect(sh(`exit ${status}`));
        expect(failed.exitCode).not.toBe(0);
      }),
      { seed: SEED, numRuns: 10 },
    );
  }, 60_000);

  it("collects stdout and stderr separately", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 100_001, max: 200_000 }),
        async (outN, errN) => {
          const out = token(outN);
          const err = token(errN);
          const result = await spawnCollect(sh(`echo ${out}; echo ${err} >&2`));

          expect(result.stdout).toContain(out);
          expect(result.stdout).not.toContain(err);
          expect(result.stderr).toContain(err);
          expect(result.stderr).not.toContain(out);
          expect(result.exitCode).toBe(0);
          expect(result.signal).toBeUndefined();
          expect(result.timedOut).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 8 },
    );
  }, 60_000);

  it("reports a signal death as 128 + the signal's number, never as a clean exit", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FATAL_SIGNALS), async (signal) => {
        const bare = signal.replace(/^SIG/, "");
        const result = await spawnCollect(sh(`kill -s ${bare} $$`));

        expect(result.exitCode).not.toBe(0);
        expect(result.exitCode).toBe(128 + signalNumber(signal));
        expect(result.signal).toBe(signal);
        expect(result.timedOut).toBe(false);
      }),
      { seed: SEED, numRuns: 8 },
    );
  }, 60_000);

  it("leaves a reason on stderr for a signal death, naming the signal", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FATAL_SIGNALS), async (signal) => {
        const bare = signal.replace(/^SIG/, "");
        const result = await spawnCollect(sh(`kill -s ${bare} $$`));

        expect(result.stderr.trim()).not.toBe("");
        expect(result.stderr).toContain(KILLED_BY_SIGNAL);
        expect(result.stderr).toContain(signal);
      }),
      { seed: SEED, numRuns: 8 },
    );
  }, 60_000);

  it("reports a command that outran timeoutMs as a timeout, not a signal death", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20, max: 120 }), async (timeoutMs) => {
        const result = await spawnCollect(sh("sleep 30"), { timeoutMs });

        expect(result.timedOut).toBe(true);
        expect(result.exitCode).toBe(124);
        expect(result.signal).toBeUndefined();
      }),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);

  it("never sets timedOut for a command that ends on its own well inside timeoutMs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 255 }),
        fc.constantFrom(...FATAL_SIGNALS),
        async (status, signal) => {
          const bare = signal.replace(/^SIG/, "");

          const exited = await spawnCollect(sh(`exit ${status}`), {
            timeoutMs: 10_000,
          });
          expect(exited.timedOut).toBe(false);
          expect(exited.exitCode).toBe(status);

          const killed = await spawnCollect(sh(`kill -s ${bare} $$`), {
            timeoutMs: 10_000,
          });
          expect(killed.timedOut).toBe(false);
          expect(killed.exitCode).toBe(128 + signalNumber(signal));
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);

  it("omits signal for every ending that is not a signal death", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (status, n) => {
          const out = token(n);
          const result = await spawnCollect(sh(`echo ${out}; echo ${out} >&2; exit ${status}`));

          expect(result.signal).toBeUndefined();
          expect(result.exitCode).toBe(status);
        },
      ),
      { seed: SEED, numRuns: 8 },
    );
  }, 60_000);

  it("resolves rather than rejects, whatever the command does", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.constantFrom<"exit" | "signal" | "missing" | "timeout">(
          "exit",
          "signal",
          "missing",
          "timeout",
        ),
        async (n, kind) => {
          let promise: Promise<unknown>;
          switch (kind) {
            case "exit":
              promise = spawnCollect(sh(`exit ${n % 256}`));
              break;
            case "signal":
              promise = spawnCollect(sh("kill -s KILL $$"));
              break;
            case "missing":
              promise = spawnCollect([`ghostrail-no-such-command-${n}`]);
              break;
            case "timeout":
              promise = spawnCollect(sh("sleep 30"), { timeoutMs: 40 });
              break;
          }

          const result = await promise;
          expect(result).toBeTypeOf("object");
          expect(result).not.toBeNull();
        },
      ),
      { seed: SEED, numRuns: 8 },
    );
  }, 60_000);

  it("reports a command that could not be spawned as non-zero with the error on stderr", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 1_000_000 }), async (n) => {
        const name = `ghostrail-no-such-command-${n}`;
        const result = await spawnCollect([name]);

        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.trim()).not.toBe("");
        expect(result.timedOut).toBe(false);
        expect(result.signal).toBeUndefined();
      }),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);

  it("is deterministic: the same command yields the same ending twice", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (status, n) => {
          const script = `echo ${token(n)}; echo ${token(n)} >&2; exit ${status}`;
          const first = await spawnCollect(sh(script));
          const second = await spawnCollect(sh(script));

          expect(second.exitCode).toBe(first.exitCode);
          expect(second.stdout).toBe(first.stdout);
          expect(second.stderr).toBe(first.stderr);
          expect(second.timedOut).toBe(first.timedOut);
          expect(second.signal).toBe(first.signal);
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);

  it("streams every complete stdout line to onLog, in order", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (count, base) => {
          const texts = Array.from({ length: count }, (_, i) => token(base + i));
          const script = texts.map((t) => `echo ${t}`).join("; ");

          const seen: { stream: string; text: string }[] = [];
          const result = await spawnCollect(sh(script), {
            onLog: (line) => seen.push({ stream: line.stream, text: line.text }),
          });

          const stdoutLines = seen
            .filter((line) => line.stream === "stdout")
            .map((line) => line.text);

          expect(stdoutLines).toEqual(texts);
          expect(result.exitCode).toBe(0);
        },
      ),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);

  it("reports a non-negative durationMs for every ending", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 255 }), async (status) => {
        const result = await spawnCollect(sh(`exit ${status}`));

        expect(typeof result.durationMs).toBe("number");
        expect(Number.isFinite(result.durationMs)).toBe(true);
        expect(result.durationMs).toBeGreaterThanOrEqual(0);
      }),
      { seed: SEED, numRuns: 6 },
    );
  }, 60_000);
});

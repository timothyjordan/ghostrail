import { spawn } from "node:child_process";
import { constants } from "node:os";
import process from "node:process";
import type { ExecOptions, ExecResult, LogLine } from "./types.js";

/**
 * Split a running text stream into complete lines.
 *
 * Given the leftover `pending` text from the previous chunk and a new `chunk`,
 * return the complete lines finished by this chunk (without their trailing
 * newline) and the new `pending` remainder (text after the last newline, which
 * may be empty). Handles `\n` and `\r\n`. A chunk with no newline yields no
 * lines and grows `pending`.
 */
export function splitStream(pending: string, chunk: string): { lines: string[]; pending: string } {
  const combined = pending + chunk;
  const parts = combined.split("\n");
  const rest = parts.pop() ?? "";
  const lines = parts.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  return { lines, pending: rest };
}

/** Said on stderr when a signal killed the command, which otherwise says nothing. */
export const KILLED_BY_SIGNAL = "process was killed by signal";

/** Default per-stream output buffer cap (16 MiB) to prevent OOM on runaway subprocesses. */
export const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * The shell's convention for a signal death, `128 + signum`, so a SIGKILL reads
 * as 137 exactly as `docker exec` and a shell already report it. Falls back to
 * 128 for a name Node reports but this platform does not number.
 */
function exitCodeForSignal(signal: NodeJS.Signals): number {
  const number = constants.signals[signal];
  return typeof number === "number" ? 128 + number : 128;
}

/**
 * Spawn a command, collect its output, and resolve an {@link ExecResult}.
 * Never rejects: a spawn error resolves with a non-zero exit code and the error
 * text on stderr. If `onLog` is given, each complete output line is delivered as
 * it arrives. A `timeoutMs` kills the process and sets `timedOut`.
 *
 * A process killed by a signal resolves with the shell's `128 + signum`, the
 * signal's name in `signal`, and a line saying so on stderr. Reading Node's
 * `code: null` as a clean 0 made a killed process indistinguishable from one
 * that exited quietly having printed nothing, which is exactly how a buffered
 * `claude --output-format json` looks when it dies mid-run: the agent adapter
 * then classified a dead run as a deliberate noop and parked the item on a
 * human instead of retrying it (TJ-1700).
 */
export function spawnCollect(
  command: readonly string[],
  options: ExecOptions & { onLog?: (line: LogLine) => void } = {},
): Promise<ExecResult> {
  const [file, ...args] = command;
  const start = Date.now();

  if (file === undefined) {
    return Promise.resolve({
      exitCode: 1,
      stdout: "",
      stderr: "spawnCollect: empty command",
      durationMs: 0,
      timedOut: false,
    });
  }

  return new Promise<ExecResult>((resolve) => {
    // detached: the child leads its own process group, so a timeout can kill the
    // whole tree (shell + its children), not just the shell — otherwise a killed
    // shell's grandchildren keep the pipes open and the call hangs.
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      detached: true,
      ...(options.stdin !== undefined ? { stdio: ["pipe", "pipe", "pipe"] as const } : {}),
    });

    if (options.stdin !== undefined && child.stdin !== null) {
      // Ignore EPIPE / write errors if the child exits before reading all of stdin.
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin, "utf8");
    }

    const killTree = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };

    const maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
    const chunks: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
    const bytes: Record<"stdout" | "stderr", number> = { stdout: 0, stderr: 0 };
    let extraStderr = "";
    let timedOut = false;
    let settled = false;
    const pending: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };

    const onData = (which: "stdout" | "stderr") => (buf: Buffer) => {
      const remaining = maxBufferBytes - bytes[which];
      if (remaining > 0) {
        const slice = buf.length <= remaining ? buf : buf.subarray(0, remaining);
        chunks[which].push(slice);
        bytes[which] += slice.length;
      }
      if (options.onLog) {
        const split = splitStream(pending[which], buf.toString("utf8"));
        pending[which] = split.pending;
        for (const line of split.lines) options.onLog({ stream: which, text: line });
      }
    };

    child.stdout?.on("data", onData("stdout"));
    child.stderr?.on("data", onData("stderr"));

    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            killTree();
          }, options.timeoutMs)
        : undefined;

    const finish = (exitCode: number, signal?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.onLog) {
        for (const which of ["stdout", "stderr"] as const) {
          if (pending[which].length > 0) options.onLog({ stream: which, text: pending[which] });
        }
      }
      resolve({
        exitCode,
        stdout: Buffer.concat(chunks.stdout).toString("utf8"),
        stderr: Buffer.concat(chunks.stderr).toString("utf8") + extraStderr,
        durationMs: Date.now() - start,
        timedOut,
        ...(signal === undefined ? {} : { signal }),
      });
    };

    child.on("error", (error) => {
      extraStderr += `${error instanceof Error ? error.message : String(error)}\n`;
      finish(127);
    });
    child.on("close", (code, signal) => {
      // A timeout is this function's own kill, and already has its own report.
      if (timedOut) return finish(124);
      if (signal !== null) {
        // Both streams are usually empty here, so without a word on stderr the
        // failure would be reported with no reason at all.
        extraStderr += `${KILLED_BY_SIGNAL} ${signal}\n`;
        return finish(exitCodeForSignal(signal), signal);
      }
      finish(code ?? 0);
    });
  });
}

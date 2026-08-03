import { spawn } from "node:child_process";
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

/**
 * Spawn a command, collect its output, and resolve an {@link ExecResult}.
 * Never rejects: a spawn error resolves with a non-zero exit code and the error
 * text on stderr. If `onLog` is given, each complete output line is delivered as
 * it arrives. A `timeoutMs` kills the process and sets `timedOut`.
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
    });

    const killTree = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const pending: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };

    const onData = (which: "stdout" | "stderr") => (buf: Buffer) => {
      const text = buf.toString("utf8");
      if (which === "stdout") stdout += text;
      else stderr += text;
      if (options.onLog) {
        const split = splitStream(pending[which], text);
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

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.onLog) {
        for (const which of ["stdout", "stderr"] as const) {
          if (pending[which].length > 0) options.onLog({ stream: which, text: pending[which] });
        }
      }
      resolve({ exitCode, stdout, stderr, durationMs: Date.now() - start, timedOut });
    };

    child.on("error", (error) => {
      stderr += `${error instanceof Error ? error.message : String(error)}\n`;
      finish(127);
    });
    child.on("close", (code) => finish(timedOut ? 124 : (code ?? 0)));
  });
}

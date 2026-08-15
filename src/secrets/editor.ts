import { spawn } from "node:child_process";

/** The env vars that name an editor, in preference order. */
const EDITOR_VARS = ["VISUAL", "EDITOR"] as const;

/**
 * The editor command to launch, as an argv array, from `$VISUAL` then
 * `$EDITOR`. The value is split on whitespace so `code -w` works. A variable
 * that is unset, empty, or only whitespace is skipped rather than chosen, so an
 * empty `VISUAL` still falls through to `EDITOR`. Undefined when neither yields
 * a command: the caller prints the path instead of guessing at an editor.
 */
export function resolveEditor(env: Record<string, string | undefined>): string[] | undefined {
  for (const name of EDITOR_VARS) {
    const parts = (env[name] ?? "").split(/\s+/).filter((part) => part.length > 0);
    if (parts.length > 0) return parts;
  }
  return undefined;
}

/**
 * Run the editor on `path`, inheriting the terminal so a full-screen editor
 * works, and resolve its exit code. Never rejects: a spawn failure resolves
 * non-zero, because the file is already written by the time this runs and a
 * failing editor is not a failing setup.
 */
export function launchEditor(command: readonly string[], path: string): Promise<number> {
  const [file, ...args] = command;
  if (file === undefined) return Promise.resolve(1);
  return new Promise<number>((resolve) => {
    const child = spawn(file, [...args, path], { stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

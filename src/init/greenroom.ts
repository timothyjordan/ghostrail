import { isAbsolute, join } from "node:path";

/**
 * Repo-local pointer to a greenroom directory holding `ghostrail.toml` and its
 * `prompts/` outside the repo. See `specs/greenroom-compatibility.spec.md`.
 */
export const GREENROOM_POINTER_FILE = ".ghostrail-config";

/**
 * Parse a pointer file's raw content into the directory it names, or
 * undefined for empty or whitespace-only content. Only the first line
 * matters, trimmed; anything after it is ignored rather than rejected, so a
 * trailing comment or newline never turns a valid pointer into no pointer.
 */
export function parseGreenroomPointer(raw: string): string | undefined {
  const line = raw.split("\n")[0]?.trim();
  return line === undefined || line.length === 0 ? undefined : line;
}

/**
 * Resolve a parsed pointer to an absolute directory: used as-is when already
 * absolute, else resolved relative to the repo it was found in.
 */
export function resolveGreenroomDir(repo: string, pointer: string): string {
  return isAbsolute(pointer) ? pointer : join(repo, pointer);
}

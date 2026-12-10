import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import type { Backend, Workspace } from "./types.js";

const WORKSPACE_WRITE_TIMEOUT_MS = 10_000;

/** Single-quote a string for safe use in a `sh -c` script. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Validate that `path` is a safe relative path confined to the workspace root.
 * Rejects empty strings, NUL bytes, leading `/` or `\`, and any `..` segment.
 */
export function assertSafeWorkspaceRelativePath(path: string): void {
  if (path.length === 0 || path.includes("\0")) {
    throw new Error(`unsafe workspace relative path: ${JSON.stringify(path)}`);
  }
  if (path.startsWith("/") || path.startsWith("\\")) {
    throw new Error(`workspace path must be relative: ${JSON.stringify(path)}`);
  }
  if (path.split(/[\\/]/).includes("..")) {
    throw new Error(`workspace path must not contain '..': ${JSON.stringify(path)}`);
  }
}

/**
 * Return every relative path prefix from the first segment down to the target,
 * prefixed with `./` so leading dashes cannot be parsed as shell options.
 */
function ancestorPrefixes(relativePath: string): string[] {
  const segments = relativePath.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) {
    throw new Error(`unsafe workspace relative path: ${JSON.stringify(relativePath)}`);
  }
  const prefixes: string[] = [];
  let current = ".";
  for (const segment of segments) {
    current = `${current}/${segment}`;
    prefixes.push(current);
  }
  return prefixes;
}

/**
 * Write `content` to `path` (relative to the workspace root) through the backend,
 * creating parent directories. Rejects absolute paths, `..` traversal, and
 * symlinked targets or parent directories. Content is base64-encoded, decoded
 * to a temp file in the target's parent directory, and atomically moved into
 * place, so it is shell-safe for any bytes and needs no stdin (which
 * {@link Backend.exec} does not provide). Works identically on every backend.
 */
export async function writeWorkspaceFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
  content: string,
): Promise<void> {
  assertSafeWorkspaceRelativePath(path);
  const prefixes = ancestorPrefixes(path);
  const target = prefixes[prefixes.length - 1] as string;
  const dir = posix.dirname(target);
  const tmpName = `.ghostrail-tmp-${randomBytes(8).toString("hex")}`;
  const tmpPath = dir === "." ? `./${tmpName}` : `${dir}/${tmpName}`;

  const encoded = Buffer.from(content, "utf8").toString("base64");
  const quotedTarget = shellQuote(target);
  const quotedTmp = shellQuote(tmpPath);
  const trapCmd = shellQuote(`rm -f ${quotedTmp}`);

  const lines: string[] = ["set -eu"];
  for (const prefix of prefixes) {
    lines.push(
      `[ ! -L ${shellQuote(prefix)} ] || { printf '%s\\n' 'refusing symlink' >&2; exit 1; }`,
    );
  }
  if (dir !== ".") {
    lines.push(`mkdir -p ${shellQuote(dir)}`);
  }
  lines.push(
    `[ ! -d ${quotedTarget} ] || { printf '%s\\n' 'refusing directory target' >&2; exit 1; }`,
  );
  lines.push(`trap ${trapCmd} EXIT`);
  lines.push(`printf %s ${shellQuote(encoded)} | base64 -d > ${quotedTmp}`);
  lines.push(`[ ! -L ${quotedTarget} ] || { printf '%s\\n' 'refusing symlink' >&2; exit 1; }`);
  lines.push(`mv -f ${quotedTmp} ${quotedTarget}`);

  const script = lines.join("\n");
  const result = await backend.exec(workspace, ["sh", "-c", script], {
    timeoutMs: WORKSPACE_WRITE_TIMEOUT_MS,
    forwardEnv: false,
  });
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `writeWorkspaceFile(${path}) failed: ${result.timedOut ? "timed out" : result.stderr.trim()}`,
    );
  }
}

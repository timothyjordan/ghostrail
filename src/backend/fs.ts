import type { Backend, Workspace } from "./types.js";

/** Single-quote a string for safe use in a `sh -c` script. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Write `content` to `path` (relative to the workspace root) through the backend,
 * creating parent directories. Content is base64-encoded and decoded in the
 * workspace, so it is shell-safe for any bytes and needs no stdin (which
 * {@link Backend.exec} does not provide). Works identically on every backend.
 */
export async function writeWorkspaceFile(
  backend: Backend,
  workspace: Workspace,
  path: string,
  content: string,
): Promise<void> {
  const encoded = Buffer.from(content, "utf8").toString("base64");
  const quotedPath = shellQuote(path);
  const script =
    `mkdir -p "$(dirname ${quotedPath})" && ` +
    `printf %s ${shellQuote(encoded)} | base64 -d > ${quotedPath}`;
  const result = await backend.exec(workspace, ["sh", "-c", script]);
  if (result.exitCode !== 0) {
    throw new Error(`writeWorkspaceFile(${path}) failed: ${result.stderr.trim()}`);
  }
}

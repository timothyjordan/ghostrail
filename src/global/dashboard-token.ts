import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Filename inside the global config directory holding the persistent dashboard token. */
export const DASHBOARD_TOKEN_FILE = "dashboard-token";

const TOKEN_BYTES = 24;

function isNodeError(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * Return the persistent dashboard service token stored under `globalDir`,
 * creating it with mode 0600 if missing or empty.
 *
 * Reusing the same token across `ghostrail start` invocations keeps existing
 * browser bookmarks valid while ensuring the long-lived dashboard service is
 * authenticated by default.
 */
export async function ensureDashboardToken(globalDir: string): Promise<string> {
  const tokenPath = join(globalDir, DASHBOARD_TOKEN_FILE);

  let existed = false;
  try {
    const existing = (await readFile(tokenPath, "utf8")).trim();
    existed = true;
    if (existing.length > 0) {
      await chmod(tokenPath, 0o600);
      return existing;
    }
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }

  await mkdir(globalDir, { recursive: true, mode: 0o700 });
  const generated = randomBytes(TOKEN_BYTES).toString("hex");

  if (!existed) {
    try {
      await writeFile(tokenPath, `${generated}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      await chmod(tokenPath, 0o600);
      return generated;
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) throw error;
      const concurrent = (await readFile(tokenPath, "utf8")).trim();
      if (concurrent.length > 0) {
        await chmod(tokenPath, 0o600);
        return concurrent;
      }
    }
  }

  // File existed but was empty/whitespace: replace atomically with 0600 permissions.
  const tmpPath = join(
    globalDir,
    `.${DASHBOARD_TOKEN_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  await writeFile(tmpPath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(tmpPath, 0o600);
  await rename(tmpPath, tokenPath);
  return generated;
}

import { randomBytes } from "node:crypto";
import { chmod, link, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** Filename inside the global config directory holding the persistent dashboard token. */
export const DASHBOARD_TOKEN_FILE = "dashboard-token";

const TOKEN_BYTES = 24;
const emptyReplaceInFlight = new Map<string, Promise<string>>();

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

  try {
    const existing = (await readFile(tokenPath, "utf8")).trim();
    if (existing.length > 0) {
      await chmod(tokenPath, 0o600);
      return existing;
    }
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }

  await mkdir(globalDir, { recursive: true, mode: 0o700 });
  const generated = randomBytes(TOKEN_BYTES).toString("hex");
  const tmpPath = `${tokenPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;

  try {
    await writeFile(tmpPath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(tmpPath, 0o600);

    try {
      await link(tmpPath, tokenPath);
      return generated;
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) throw error;
    }

    const concurrent = (await readFile(tokenPath, "utf8")).trim();
    if (concurrent.length > 0) {
      await chmod(tokenPath, 0o600);
      return concurrent;
    }

    // Pre-existing file was empty or whitespace-only: replace atomically and
    // serialize in-process replacements so concurrent callers converge on one token.
    const key = resolve(tokenPath);
    const pending = emptyReplaceInFlight.get(key);
    if (pending !== undefined) {
      return await pending;
    }

    const replacePromise = (async (): Promise<string> => {
      const rechecked = (await readFile(tokenPath, "utf8")).trim();
      if (rechecked.length > 0) {
        await chmod(tokenPath, 0o600);
        return rechecked;
      }
      await rename(tmpPath, tokenPath);
      const persisted = (await readFile(tokenPath, "utf8")).trim();
      return persisted.length > 0 ? persisted : generated;
    })();
    emptyReplaceInFlight.set(key, replacePromise);
    try {
      return await replacePromise;
    } finally {
      emptyReplaceInFlight.delete(key);
    }
  } finally {
    await unlink(tmpPath).catch(() => {});
  }
}

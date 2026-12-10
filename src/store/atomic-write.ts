import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import process from "node:process";

/**
 * Write a file atomically by writing to a sibling temporary file in the same
 * directory and renaming it into place. Removes the temporary file if writing
 * or renaming fails so partial files are never left behind.
 */
export async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    if (typeof content === "string") {
      await writeFile(tmpPath, content, "utf8");
    } else {
      await writeFile(tmpPath, content);
    }
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

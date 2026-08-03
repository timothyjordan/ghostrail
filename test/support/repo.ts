import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnCollect } from "../../src/backend/proc.js";

/** Create a throwaway git repo on `main` with a committed MARKER.txt = "hello". */
export async function makeTestRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-testrepo-"));
  const steps: string[][] = [
    ["git", "-C", dir, "init", "-q", "-b", "main"],
    ["git", "-C", dir, "config", "user.email", "test@ghostrail.dev"],
    ["git", "-C", dir, "config", "user.name", "Ghostrail Test"],
    ["sh", "-c", `printf 'hello' > ${JSON.stringify(join(dir, "MARKER.txt"))}`],
    ["git", "-C", dir, "add", "-A"],
    ["git", "-C", dir, "commit", "-q", "-m", "init"],
  ];
  for (const step of steps) {
    const result = await spawnCollect(step);
    if (result.exitCode !== 0) {
      throw new Error(`test repo setup failed (${step.join(" ")}): ${result.stderr.trim()}`);
    }
  }
  return dir;
}

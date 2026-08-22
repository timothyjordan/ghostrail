import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import type { Backend, LogLine, ProvisionSpec } from "../../src/backend/types.js";

/** Create a throwaway git repo on `main` with a committed MARKER.txt = "hello". */
async function makeTestRepo(): Promise<string> {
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

const sh = (script: string): string[] => ["sh", "-c", script];

/**
 * Register the shared backend conformance suite. Every backend must satisfy the
 * same five-verb contract, so both the local-worktree and container backends
 * run this identical suite. `makeBackend` returns a fresh backend instance.
 */
export function backendConformance(
  name: string,
  makeBackend: () => Backend,
  image?: string,
  testTimeoutMs = 15_000,
): void {
  describe(`${name} backend conformance`, () => {
    let repoPath: string;
    let backend: Backend;

    const spec = (branch: string): ProvisionSpec => ({
      repoPath,
      baseBranch: "main",
      branch,
      ...(image === undefined ? {} : { image }),
    });

    /** `it` with the backend's per-test timeout (container provisioning is slow). */
    const test = (label: string, fn: () => Promise<void>): void => {
      it(label, fn, testTimeoutMs);
    };

    beforeAll(async () => {
      repoPath = await makeTestRepo();
      backend = makeBackend();
    }, testTimeoutMs);

    afterAll(async () => {
      if (repoPath) await rm(repoPath, { recursive: true, force: true });
    });

    test("provision returns a workspace on the requested branch", async () => {
      const ws = await backend.provision(spec("work/a"));
      try {
        expect(ws.branch).toBe("work/a");
        expect(ws.backend).toBe(backend.kind);
        expect(ws.ref.length).toBeGreaterThan(0);
      } finally {
        await backend.teardown(ws);
      }
    });

    test("the workspace carries the base branch's committed content", async () => {
      const ws = await backend.provision(spec("work/content"));
      try {
        const result = await backend.exec(ws, sh("cat MARKER.txt"));
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("hello");
      } finally {
        await backend.teardown(ws);
      }
    });

    test("exec reports non-zero exit codes", async () => {
      const ws = await backend.provision(spec("work/exit"));
      try {
        const result = await backend.exec(ws, sh("exit 3"));
        expect(result.exitCode).toBe(3);
        expect(result.timedOut).toBe(false);
      } finally {
        await backend.teardown(ws);
      }
    });

    test("stream delivers output line by line", async () => {
      const ws = await backend.provision(spec("work/stream"));
      try {
        const lines: LogLine[] = [];
        const result = await backend.stream(ws, sh("printf 'a\\nb\\nc\\n'"), (line) =>
          lines.push(line),
        );
        expect(result.exitCode).toBe(0);
        const stdout = lines.filter((l) => l.stream === "stdout").map((l) => l.text);
        expect(stdout).toEqual(["a", "b", "c"]);
      } finally {
        await backend.teardown(ws);
      }
    });

    test("enforces a timeout", async () => {
      const ws = await backend.provision(spec("work/timeout"));
      try {
        const result = await backend.exec(ws, sh("sleep 5"), { timeoutMs: 500 });
        expect(result.timedOut).toBe(true);
        expect(result.exitCode).not.toBe(0);
      } finally {
        await backend.teardown(ws);
      }
    });

    test("provisions are isolated from one another", async () => {
      const a = await backend.provision(spec("work/iso-a"));
      const b = await backend.provision(spec("work/iso-b"));
      try {
        await backend.exec(a, sh("echo scratch > SCRATCH.txt"));
        const seen = await backend.exec(b, sh("cat SCRATCH.txt 2>/dev/null || echo MISSING"));
        expect(seen.stdout).toContain("MISSING");
      } finally {
        await backend.teardown(a);
        await backend.teardown(b);
      }
    });

    // The regression behind TJ-1564. A factory branch name is derived from the
    // item id, so every attempt reuses it, and teardown removes the worktree
    // without removing the branch. `worktree add -b` then refused the leftover,
    // and the item was claimed and reset every tick, forever, without ever
    // reaching the agent.
    test("provisions over a branch an earlier run left behind", async () => {
      const abandoned = await backend.provision(spec("work/stale"));
      // Committed, so the retry inheriting this branch would be visible as
      // content rather than only as a ref that happens to exist.
      await backend.exec(
        abandoned,
        sh(
          "printf 'from the abandoned attempt' > MARKER.txt && git add -A && " +
            "git -c user.email=test@ghostrail.dev -c user.name='Ghostrail Test' " +
            "commit -q -m 'never reviewed, never pushed'",
        ),
      );
      await backend.teardown(abandoned);

      const retry = await backend.provision(spec("work/stale"));
      try {
        expect(retry.branch).toBe("work/stale");
        // From the base branch, not from where the abandoned attempt left off.
        const result = await backend.exec(retry, sh("cat MARKER.txt"));
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("hello");
      } finally {
        await backend.teardown(retry);
      }
    });

    test("teardown is idempotent", async () => {
      const ws = await backend.provision(spec("work/teardown"));
      await backend.teardown(ws);
      await expect(backend.teardown(ws)).resolves.toBeUndefined();
    });
  });
}

import { describe, expect, it } from "vitest";
import { dockerExecArgs } from "../../src/backend/docker.js";
import { DEFAULT_MAX_BUFFER_BYTES, spawnCollect } from "../../src/backend/proc.js";

describe("spawnCollect stdin support", () => {
  it("delivers UTF-8 stdin text to the child process and closes stdin", async () => {
    const payload = "line one\nline two with unicode: cafe\n";
    const result = await spawnCollect(["cat"], { stdin: payload });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(payload);
    expect(result.stderr).toBe("");
    expect(result.timedOut).toBe(false);
  });

  it("handles empty string stdin cleanly", async () => {
    const result = await spawnCollect(["cat"], { stdin: "" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.timedOut).toBe(false);
  });

  it("ignores EPIPE when the child exits before reading all of stdin", async () => {
    const largePayload = "x".repeat(512 * 1024);
    const result = await spawnCollect(["true"], { stdin: largePayload });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
  });
});

describe("spawnCollect maxBufferBytes cap", () => {
  it("defaults DEFAULT_MAX_BUFFER_BYTES to 16 MiB", () => {
    expect(DEFAULT_MAX_BUFFER_BYTES).toBe(16 * 1024 * 1024);
  });

  it("returns exact output with no truncation marker when within maxBufferBytes", async () => {
    const result = await spawnCollect(["node", "-e", 'process.stdout.write("x".repeat(1024))'], {
      maxBufferBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe("x".repeat(1024));
    expect(result.stderr).toBe("");
  });

  it("caps stdout with head + tail while draining the rest without deadlocking", async () => {
    const result = await spawnCollect(["node", "-e", 'process.stdout.write("a".repeat(4096))'], {
      maxBufferBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe(`${"a".repeat(512)}\n...[output truncated]...\n${"a".repeat(512)}`);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThanOrEqual(1024 + 64);
    expect(result.stderr).toContain("[ghostrail: stdout truncated to 1024 bytes]");
  });

  it("preserves trailing JSONL marker lines when stdout exceeds maxBufferBytes", async () => {
    const finalLine = '{"type":"turn.completed","costUsd":1.23}\n';
    const script = `process.stdout.write("H".repeat(600) + "m".repeat(3496) + ${JSON.stringify(finalLine)});`;
    const result = await spawnCollect(["node", "-e", script], {
      maxBufferBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.startsWith("H".repeat(512))).toBe(true);
    expect(result.stdout).toContain("\n...[output truncated]...\n");
    expect(result.stdout.endsWith(finalLine)).toBe(true);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThanOrEqual(1024 + 64);
    expect(result.stderr).toContain("[ghostrail: stdout truncated to 1024 bytes]");
  });

  it("caps stderr independently at maxBufferBytes", async () => {
    const result = await spawnCollect(
      [
        "node",
        "-e",
        'process.stdout.write("o".repeat(4096)); process.stderr.write("e".repeat(4096));',
      ],
      { maxBufferBytes: 1024 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe(`${"o".repeat(512)}\n...[output truncated]...\n${"o".repeat(512)}`);
    expect(result.stderr).toBe(
      `${"e".repeat(512)}\n...[output truncated]...\n${"e".repeat(512)}\n[ghostrail: stdout truncated to 1024 bytes]`,
    );
  });
});

describe("dockerExecArgs stdin flag", () => {
  it("includes -i when stdin is provided", () => {
    const args = dockerExecArgs("c1", ["codex", "exec", "-"], { stdin: "hello" });
    expect(args.slice(0, 2)).toEqual(["exec", "-i"]);
  });

  it("includes -i even when stdin is an empty string", () => {
    const args = dockerExecArgs("c1", ["cat"], { stdin: "" });
    expect(args.slice(0, 2)).toEqual(["exec", "-i"]);
  });

  it("omits -i when stdin is undefined", () => {
    const args = dockerExecArgs("c1", ["echo", "hi"], {});
    expect(args).not.toContain("-i");
  });
});

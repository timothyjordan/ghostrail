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

  it("caps stdout at maxBufferBytes while draining the rest without deadlocking", async () => {
    const result = await spawnCollect(["node", "-e", 'process.stdout.write("a".repeat(4096))'], {
      maxBufferBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBe(1024);
    expect(result.stdout).toBe("a".repeat(1024));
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
    expect(result.stdout).toBe("o".repeat(1024));
    expect(result.stderr).toBe("e".repeat(1024));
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

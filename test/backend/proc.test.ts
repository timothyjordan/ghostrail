import { describe, expect, it } from "vitest";
import { dockerExecArgs } from "../../src/backend/docker.js";
import { spawnCollect } from "../../src/backend/proc.js";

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

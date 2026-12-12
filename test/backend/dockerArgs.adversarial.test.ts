import { describe, expect, it } from "vitest";
import {
  dockerCpArgs,
  dockerExecArgs,
  dockerRmArgs,
  dockerRunArgs,
} from "../../src/backend/docker.js";

describe("dockerRunArgs", () => {
  it("returns the exact detached run argument array", () => {
    expect(dockerRunArgs("c", "img")).toEqual([
      "run",
      "-d",
      "--name",
      "c",
      "-w",
      "/work",
      "img",
      "sleep",
      "infinity",
    ]);
  });

  it("places name and image in their exact positions", () => {
    expect(dockerRunArgs("myctr", "alpine:3")).toEqual([
      "run",
      "-d",
      "--name",
      "myctr",
      "-w",
      "/work",
      "alpine:3",
      "sleep",
      "infinity",
    ]);
  });

  it("returns a fresh array on each call", () => {
    const a = dockerRunArgs("c", "img");
    const b = dockerRunArgs("c", "img");
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe("dockerExecArgs", () => {
  it("builds a plain exec with no options", () => {
    expect(dockerExecArgs("c", ["echo", "hi"])).toEqual(["exec", "-w", "/work", "c", "echo", "hi"]);
  });

  it("resolves cwd under /work and emits -e KEY=VALUE for a single env entry", () => {
    expect(dockerExecArgs("c", ["ls"], { cwd: "sub", env: { A: "1" } })).toEqual([
      "exec",
      "-w",
      "/work/sub",
      "-e",
      "A=1",
      "c",
      "ls",
    ]);
  });

  it("ends at name for an empty command", () => {
    expect(dockerExecArgs("c", [])).toEqual(["exec", "-w", "/work", "c"]);
  });

  it("uses /work when options is provided without cwd", () => {
    expect(dockerExecArgs("c", ["ls"], {})).toEqual(["exec", "-w", "/work", "c", "ls"]);
  });

  it("uses /work when cwd is explicitly undefined", () => {
    expect(dockerExecArgs("c", ["ls"], { cwd: undefined })).toEqual([
      "exec",
      "-w",
      "/work",
      "c",
      "ls",
    ]);
  });

  it("preserves env insertion order, emitting -e KEY=VALUE for inline env", () => {
    expect(dockerExecArgs("c", ["run"], { env: { B: "2", A: "1", C: "3" } })).toEqual([
      "exec",
      "-w",
      "/work",
      "-e",
      "B=2",
      "-e",
      "A=1",
      "-e",
      "C=3",
      "c",
      "run",
    ]);
  });

  it("emits -e KEY without =VALUE for envByName so secret values never appear in argv", () => {
    const args = dockerExecArgs("c", ["run"], {
      envByName: ["ANTHROPIC_API_KEY", "GH_TOKEN"],
    });
    expect(args).toEqual([
      "exec",
      "-w",
      "/work",
      "-e",
      "ANTHROPIC_API_KEY",
      "-e",
      "GH_TOKEN",
      "c",
      "run",
    ]);
    expect(args.some((arg) => arg.includes("="))).toBe(false);
  });

  it("emits inline env before envByName flags, then name and command", () => {
    expect(
      dockerExecArgs("box", ["node", "index.js", "--flag"], {
        cwd: "app/src",
        env: { PATH: "/bin", HOME: "/ghostrail-profile" },
        envByName: ["ANTHROPIC_API_KEY"],
      }),
    ).toEqual([
      "exec",
      "-w",
      "/work/app/src",
      "-e",
      "PATH=/bin",
      "-e",
      "HOME=/ghostrail-profile",
      "-e",
      "ANTHROPIC_API_KEY",
      "box",
      "node",
      "index.js",
      "--flag",
    ]);
  });

  it("emits no -e flags for an empty env object and empty envByName array", () => {
    expect(dockerExecArgs("c", ["ls"], { env: {}, envByName: [] })).toEqual([
      "exec",
      "-w",
      "/work",
      "c",
      "ls",
    ]);
  });

  it("appends every element of a multi-element command in order", () => {
    expect(dockerExecArgs("c", ["a", "b", "c", "d"])).toEqual([
      "exec",
      "-w",
      "/work",
      "c",
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("ignores timeoutMs and does not add it to the args", () => {
    expect(dockerExecArgs("c", ["ls"], { timeoutMs: 5000 })).toEqual([
      "exec",
      "-w",
      "/work",
      "c",
      "ls",
    ]);
  });

  it("does not mutate a frozen command array and returns equal contents", () => {
    const command = Object.freeze(["echo", "hi"]) as readonly string[];
    expect(() => dockerExecArgs("c", command)).not.toThrow();
    dockerExecArgs("c", command);
    expect(command).toEqual(["echo", "hi"]);
  });

  it("does not mutate a frozen env object or frozen envByName array", () => {
    const env = Object.freeze({ A: "1", B: "2" });
    const envByName = Object.freeze(["SECRET_A", "SECRET_B"]) as readonly string[];
    expect(() => dockerExecArgs("c", ["ls"], { env, envByName })).not.toThrow();
    dockerExecArgs("c", ["ls"], { env, envByName });
    expect(env).toEqual({ A: "1", B: "2" });
    expect(envByName).toEqual(["SECRET_A", "SECRET_B"]);
  });

  it("returns a fresh array on repeated calls with the same input", () => {
    const a = dockerExecArgs("c", ["ls"], { cwd: "sub", env: { A: "1" }, envByName: ["S"] });
    const b = dockerExecArgs("c", ["ls"], { cwd: "sub", env: { A: "1" }, envByName: ["S"] });
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe("dockerCpArgs", () => {
  it("returns the exact cp argument array", () => {
    expect(dockerCpArgs("/tmp/x/.", "c")).toEqual(["cp", "/tmp/x/.", "c:/work"]);
  });

  it("appends :/work to the container name as the destination", () => {
    expect(dockerCpArgs("/host/path", "box")).toEqual(["cp", "/host/path", "box:/work"]);
  });

  it("returns a fresh array on each call", () => {
    const a = dockerCpArgs("/tmp/x/.", "c");
    const b = dockerCpArgs("/tmp/x/.", "c");
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe("dockerRmArgs", () => {
  it("returns the exact force-remove argument array", () => {
    expect(dockerRmArgs("c")).toEqual(["rm", "-f", "c"]);
  });

  it("places the container name last", () => {
    expect(dockerRmArgs("container-9")).toEqual(["rm", "-f", "container-9"]);
  });

  it("returns a fresh array on each call", () => {
    const a = dockerRmArgs("c");
    const b = dockerRmArgs("c");
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

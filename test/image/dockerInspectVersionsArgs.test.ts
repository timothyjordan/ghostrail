import { describe, expect, it } from "vitest";

import { dockerInspectVersionsArgs } from "../../src/image/build.js";

describe("dockerInspectVersionsArgs", () => {
  it("runs a disposable container overriding entrypoint to sh with the given tag", () => {
    const args = dockerInspectVersionsArgs("ghostrail-factory:local");

    expect(args.slice(0, 6)).toEqual([
      "run",
      "--rm",
      "--entrypoint",
      "sh",
      "ghostrail-factory:local",
      "-c",
    ]);
    expect(args).toHaveLength(7);
  });

  it("inspects node, gh, and claude with unknown fallback", () => {
    const args = dockerInspectVersionsArgs("my-image:v1");
    const script = args[6] ?? "";

    expect(script).toContain("node --version");
    expect(script).toContain("gh --version");
    expect(script).toContain("claude --version");
    expect(script).toContain("unknown");
  });

  it("preserves spaces and special characters in the tag as a single element", () => {
    const tag = "registry.example.com:5000/my team/factory:v2";
    const args = dockerInspectVersionsArgs(tag);

    expect(args[4]).toBe(tag);
    expect(args).toHaveLength(7);
  });

  it("returns a fresh array on every call", () => {
    const first = dockerInspectVersionsArgs("img:1");
    first[0] = "MUTATED";
    const second = dockerInspectVersionsArgs("img:1");

    expect(second[0]).toBe("run");
    expect(second).not.toBe(first);
  });
});

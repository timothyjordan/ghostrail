import { describe, expect, it } from "vitest";
import { tempRoots } from "../../src/global/tempdir.js";

/** Oracle: specs/init-declines-temp-dirs.spec.md, "`tempRoots`". */

describe("tempRoots", () => {
  it("always includes /tmp and /var/tmp", () => {
    expect(tempRoots({})).toEqual(["/tmp", "/var/tmp"]);
  });

  it("adds $TMPDIR when it is set to a non-empty string", () => {
    expect(tempRoots({ TMPDIR: "/custom/scratch" })).toEqual([
      "/tmp",
      "/var/tmp",
      "/custom/scratch",
    ]);
  });

  it("ignores an empty $TMPDIR", () => {
    expect(tempRoots({ TMPDIR: "" })).toEqual(["/tmp", "/var/tmp"]);
  });

  it("ignores an undefined $TMPDIR", () => {
    expect(tempRoots({ TMPDIR: undefined })).toEqual(["/tmp", "/var/tmp"]);
  });

  it("returns a fresh array each call", () => {
    const first = tempRoots({});
    first.push("/mutated");
    expect(tempRoots({})).toEqual(["/tmp", "/var/tmp"]);
  });
});

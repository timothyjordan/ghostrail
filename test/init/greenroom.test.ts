import { describe, expect, it } from "vitest";
import {
  GREENROOM_POINTER_FILE,
  parseGreenroomPointer,
  resolveGreenroomDir,
} from "../../src/init/greenroom.js";

/**
 * Oracle: specs/greenroom-compatibility.spec.md, "Resolving config outside the
 * repo" and the `.ghostrail-config` pointer file vocabulary.
 */

describe("GREENROOM_POINTER_FILE", () => {
  it("is the documented repo-local filename", () => {
    expect(GREENROOM_POINTER_FILE).toBe(".ghostrail-config");
  });
});

describe("parseGreenroomPointer", () => {
  it("returns the trimmed first line", () => {
    expect(parseGreenroomPointer("/some/dir\n")).toBe("/some/dir");
  });

  it("trims surrounding whitespace on the first line", () => {
    expect(parseGreenroomPointer("  /some/dir  \n")).toBe("/some/dir");
  });

  it("ignores everything after the first line", () => {
    expect(parseGreenroomPointer("/some/dir\nsome trailing comment\n")).toBe("/some/dir");
  });

  it("returns undefined for empty content", () => {
    expect(parseGreenroomPointer("")).toBeUndefined();
  });

  it("returns undefined for whitespace-only content", () => {
    expect(parseGreenroomPointer("   \n\n")).toBeUndefined();
  });

  it("returns undefined when the first line is blank but later lines are not", () => {
    expect(parseGreenroomPointer("\n/some/dir\n")).toBeUndefined();
  });
});

describe("resolveGreenroomDir", () => {
  it("uses an absolute pointer as-is", () => {
    expect(resolveGreenroomDir("/repo", "/elsewhere/greenroom")).toBe("/elsewhere/greenroom");
  });

  it("resolves a relative pointer against the repo, normalizing '..' segments", () => {
    expect(resolveGreenroomDir("/repo", "../greenroom")).toBe("/greenroom");
  });

  it("resolves a bare relative directory name against the repo", () => {
    expect(resolveGreenroomDir("/repo", "greenroom")).toBe("/repo/greenroom");
  });
});

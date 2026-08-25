import { describe, expect, it } from "vitest";
import { isUnderRoot } from "../../src/global/tempdir.js";

/**
 * Oracle: specs/init-declines-temp-dirs.spec.md, "`isUnderRoot`".
 *
 * The point of this function is the component-wise comparison, not a string
 * prefix: `/tmp/foobar` must not be mistaken for a child of `/tmp/foo` just
 * because one string starts with the other.
 */

describe("isUnderRoot: membership", () => {
  it("is true when the path is exactly a root", () => {
    expect(isUnderRoot("/tmp", ["/tmp", "/var/tmp"])).toBe(true);
  });

  it("is true for a direct child of a root", () => {
    expect(isUnderRoot("/tmp/scratch", ["/tmp"])).toBe(true);
  });

  it("is true for a deeply nested descendant", () => {
    expect(isUnderRoot("/tmp/a/b/c/d", ["/tmp"])).toBe(true);
  });

  it("matches whichever root applies among several", () => {
    expect(isUnderRoot("/var/tmp/x", ["/tmp", "/var/tmp", "/custom/tmp"])).toBe(true);
  });
});

describe("isUnderRoot: the string-prefix trap", () => {
  it("does not treat a sibling whose name extends the root's as a child", () => {
    expect(isUnderRoot("/tmp/foobar", ["/tmp/foo"])).toBe(false);
  });

  it("does not treat the root's parent as under the root", () => {
    expect(isUnderRoot("/tmp/foo", ["/tmp/foo/bar"])).toBe(false);
  });

  it("does not match an unrelated path that merely shares a prefix substring", () => {
    expect(isUnderRoot("/tmpfoo/bar", ["/tmp"])).toBe(false);
  });
});

describe("isUnderRoot: no match", () => {
  it("is false when no root relates to the path at all", () => {
    expect(isUnderRoot("/home/dev/project", ["/tmp", "/var/tmp"])).toBe(false);
  });

  it("is false for an empty roots list", () => {
    expect(isUnderRoot("/tmp/anything", [])).toBe(false);
  });
});

describe("isUnderRoot: purity", () => {
  it("is deterministic and mutates neither argument", () => {
    const roots = ["/tmp", "/var/tmp"];
    const first = isUnderRoot("/tmp/x", roots);
    const second = isUnderRoot("/tmp/x", roots);
    expect(second).toBe(first);
    expect(roots).toEqual(["/tmp", "/var/tmp"]);
  });
});

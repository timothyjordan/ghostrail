import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isTempPath } from "../../src/global/tempdir.js";

/**
 * Oracle: specs/init-declines-temp-dirs.spec.md, "`isTempPath`".
 *
 * Every real directory this suite can create lives under the OS temp dir, so
 * the "resolves through symlinks" guarantee is exercised with real fixtures,
 * while "a path that is not temp at all" is exercised with fabricated,
 * nonexistent absolute paths: `realpath` fails to resolve those (ENOENT) and
 * falls back to the unresolved string, which is exactly the documented
 * best-effort behavior and needs no real, non-temp directory to prove.
 */

describe("isTempPath: plain (already-resolved) paths", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "ghostrail-isTempPath-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("is true for a path under the real OS temp dir", async () => {
    const target = join(base, "scaffold");
    await mkdir(target);
    expect(await isTempPath(target, {})).toBe(true);
  });

  it("is true for a path under $TMPDIR", async () => {
    const target = join(base, "scaffold");
    await mkdir(target);
    expect(await isTempPath(target, { TMPDIR: base })).toBe(true);
  });
});

describe("isTempPath: symlink resolution", () => {
  let base: string;
  let realRoot: string;
  let linkRoot: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "ghostrail-isTempPath-link-"));
    realRoot = join(base, "real-tmp");
    linkRoot = join(base, "linked-tmp");
    await mkdir(realRoot);
    await symlink(realRoot, linkRoot);
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("is true when only the candidate path is reached through a symlinked root", async () => {
    const target = join(realRoot, "scaffold");
    await mkdir(target);
    // Give the *symlink* as $TMPDIR; the candidate path is the real directory.
    expect(await isTempPath(target, { TMPDIR: linkRoot })).toBe(true);
  });

  it("is true when only the candidate path itself is a symlinked spelling", async () => {
    const target = join(realRoot, "scaffold");
    await mkdir(target);
    const linkedTarget = join(linkRoot, "scaffold");
    expect(await isTempPath(linkedTarget, { TMPDIR: realRoot })).toBe(true);
  });
});

describe("isTempPath: not a temp path", () => {
  it("is false for a fabricated, nonexistent path unrelated to any root", async () => {
    expect(await isTempPath("/home/dev/project", { TMPDIR: "/custom/tmp" })).toBe(false);
  });

  it("is false for a path that merely shares a prefix substring with a root", async () => {
    expect(await isTempPath("/tmpfoo/bar", {})).toBe(false);
  });

  it("never throws for a path or $TMPDIR that does not exist", async () => {
    await expect(isTempPath("/does/not/exist/at/all", { TMPDIR: "/also/missing" })).resolves.toBe(
      false,
    );
  });
});

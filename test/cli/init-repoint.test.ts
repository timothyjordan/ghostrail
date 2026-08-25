// Integration tests for TJ-1652, from specs/init-repoint-confirmation.spec.md.
//
// `registerGhostrail` is called by both plain `init` and `init --update`, and
// both share this test file: the silent-repoint bug does not care which
// command reached it, so neither should the fix.
//
// Every `cmdInit` call here passes `--register`, because the fixtures are two
// checkouts under the OS temp dir and registration is otherwise skipped for a
// temp path (TJ-1654). That guard is orthogonal to what these tests assert:
// they need an entry in the registry before a repoint has anything to move.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import { cmdInit } from "../../src/cli/commands.js";
import { makeTestRepo } from "../support/repo.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
  };
}

/** Two checkouts of "the same repo": distinct working trees, one shared origin URL. */
async function twoCheckoutsOfOneRepo(): Promise<[string, string]> {
  const a = await makeTestRepo();
  const b = await makeTestRepo();
  const origin = "https://github.com/acme/proj.git";
  for (const dir of [a, b]) {
    const result = await spawnCollect(["git", "-C", dir, "remote", "add", "origin", origin]);
    if (result.exitCode !== 0) throw new Error(`could not set origin: ${result.stderr}`);
  }
  return [a, b];
}

describe("init never repoints a registered ghostrail without being asked", () => {
  let globalDir: string;
  let a: string;
  let b: string;

  const env = (): Record<string, string> => ({ GHOSTRAIL_HOME: globalDir });

  beforeEach(async () => {
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-repoint-home-"));
    [a, b] = await twoCheckoutsOfOneRepo();
  });

  afterEach(async () => {
    await rm(globalDir, { recursive: true, force: true });
    await rm(a, { recursive: true, force: true });
    await rm(b, { recursive: true, force: true });
  });

  it("reports the mismatch and leaves the registry alone on `init --update`", async () => {
    const first = capture();
    expect(await cmdInit(["code", "--repo", a, "--register"], first.streams, a, env())).toBe(0);

    const registryBefore = await readFile(join(globalDir, "ghostrails.toml"), "utf8");
    expect(registryBefore).toContain(a);

    const second = capture();
    expect(
      await cmdInit(["code", "--repo", b, "--update", "--register"], second.streams, b, env()),
    ).toBe(0);

    expect(second.text()).toContain("registered at a different checkout");
    expect(second.text()).toContain(`registered: ${a}`);
    expect(second.text()).toContain(`this one:   ${b}`);
    expect(second.text()).not.toContain("pointed it at this checkout");

    const registryAfter = await readFile(join(globalDir, "ghostrails.toml"), "utf8");
    expect(registryAfter).toBe(registryBefore);
  });

  it("reports the mismatch and leaves the registry alone on a plain `init` too", async () => {
    const first = capture();
    expect(await cmdInit(["code", "--repo", a, "--register"], first.streams, a, env())).toBe(0);
    const registryBefore = await readFile(join(globalDir, "ghostrails.toml"), "utf8");

    const second = capture();
    expect(await cmdInit(["code", "--repo", b, "--register"], second.streams, b, env())).toBe(0);

    expect(second.text()).toContain("registered at a different checkout");
    const registryAfter = await readFile(join(globalDir, "ghostrails.toml"), "utf8");
    expect(registryAfter).toBe(registryBefore);
  });

  it("moves the entry when --repoint is passed explicitly", async () => {
    await cmdInit(["code", "--repo", a, "--register"], capture().streams, a, env());

    const third = capture();
    expect(
      await cmdInit(
        ["code", "--repo", b, "--update", "--repoint", "--register"],
        third.streams,
        b,
        env(),
      ),
    ).toBe(0);

    expect(third.text()).toContain("pointed it at this checkout");
    expect(third.text()).toContain(`was: ${a}`);
    expect(third.text()).toContain(`now: ${b}`);

    const registryAfter = await readFile(join(globalDir, "ghostrails.toml"), "utf8");
    expect(registryAfter).toContain(b);
    expect(registryAfter).not.toContain(a);
  });

  it("--repoint never turns `watch` back on for a ghostrail switched off", async () => {
    await cmdInit(["code", "--repo", a, "--register"], capture().streams, a, env());
    const registryPath = join(globalDir, "ghostrails.toml");
    const registered = await readFile(registryPath, "utf8");
    await writeFile(registryPath, registered.replace("watch = true", "watch = false"), "utf8");

    await cmdInit(
      ["code", "--repo", b, "--update", "--repoint", "--register"],
      capture().streams,
      b,
      env(),
    );

    const registryAfter = await readFile(registryPath, "utf8");
    expect(registryAfter).toContain("watch = false");
  });
});

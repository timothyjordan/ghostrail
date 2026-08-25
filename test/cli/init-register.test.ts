// Integration tests for TJ-1654: `init` declines to register a ghostrail
// scaffolded under a temp directory, and `--register` overrides that.
//
// Every `repo` fixture here is created with `mkdtemp(tmpdir(), ...)`, which is
// exactly the shape of directory the bug was filed over, so the default path
// through these tests is the regression itself: run `init`, and check nothing
// lands in the registry unless asked to. Each test gets its own $GHOSTRAIL_HOME
// so registrations from one test can never leak into another's assertions.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
  };
}

async function registryText(globalDir: string): Promise<string | undefined> {
  try {
    return await readFile(join(globalDir, "ghostrails.toml"), "utf8");
  } catch {
    return undefined;
  }
}

describe("cmdInit: registration under a temp directory", () => {
  let repo: string;
  let globalDir: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-register-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-init-register-home-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("scaffolds but declines to register, and says why", async () => {
    const { streams, text } = capture();
    expect(
      await cmdInit(["code", "--repo", repo], streams, repo, { GHOSTRAIL_HOME: globalDir }),
    ).toBe(0);

    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain("[factory]");
    expect(text()).toContain("not registered");
    expect(text()).toContain("temp directory");
    expect(text()).not.toContain("registered ghostrail");
    expect(await registryText(globalDir)).toBeUndefined();
  });

  it("names --register as the way to register it anyway", async () => {
    const { streams, text } = capture();
    await cmdInit(["code", "--repo", repo], streams, repo, { GHOSTRAIL_HOME: globalDir });
    expect(text()).toContain("--register");
  });

  it("registers anyway when --register is given", async () => {
    const { streams, text } = capture();
    expect(
      await cmdInit(["code", "--repo", repo, "--register"], streams, repo, {
        GHOSTRAIL_HOME: globalDir,
      }),
    ).toBe(0);

    expect(text()).toContain("registered ghostrail");
    const registry = await registryText(globalDir);
    expect(registry).toBeDefined();
    expect(registry).toContain(repo);
  });

  it("still scaffolds normally even though it declines to register", async () => {
    const { streams } = capture();
    expect(
      await cmdInit(["code", "--repo", repo], streams, repo, { GHOSTRAIL_HOME: globalDir }),
    ).toBe(0);
    expect(await readFile(join(repo, "prompts", "resolve-issue.md"), "utf8")).toContain(
      "result.json",
    );
  });
});

describe("cmdInit --update: the same temp-directory rule", () => {
  let repo: string;
  let globalDir: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-register-update-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-init-register-update-home-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("declines to register on --update, same as plain init", async () => {
    const env = { GHOSTRAIL_HOME: globalDir };
    const first = capture();
    await cmdInit(["code", "--repo", repo], first.streams, repo, env);

    const second = capture();
    expect(await cmdInit(["code", "--repo", repo, "--update"], second.streams, repo, env)).toBe(0);
    expect(second.text()).toContain("not registered");
    expect(await registryText(globalDir)).toBeUndefined();
  });

  it("registers on --update when --register is given", async () => {
    const env = { GHOSTRAIL_HOME: globalDir };
    const first = capture();
    await cmdInit(["code", "--repo", repo], first.streams, repo, env);

    const second = capture();
    expect(
      await cmdInit(["code", "--repo", repo, "--update", "--register"], second.streams, repo, env),
    ).toBe(0);
    expect(second.text()).toContain("registered ghostrail");
    expect(await registryText(globalDir)).toContain(repo);
  });
});

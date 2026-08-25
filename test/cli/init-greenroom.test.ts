// Integration tests for `ghostrail init <template> --greenroom`, from
// specs/greenroom-compatibility.spec.md. Covers scaffolding into an external
// directory, converting a repo already set up the plain way, the pointer
// file it leaves behind, and how that pointer feeds back into
// `ghostrailHealth`.

import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit, ghostrailHealth } from "../../src/cli/commands.js";
import { MANIFEST_FILE } from "../../src/init/template.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("cmdInit --greenroom", () => {
  let repo: string;
  let greenroomDir: string;
  let globalDir: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-greenroom-repo-"));
    greenroomDir = await mkdtemp(join(tmpdir(), "ghostrail-greenroom-dir-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-greenroom-home-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(greenroomDir, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("scaffolds into the given directory, not the repo, from a fresh repo", async () => {
    const { streams } = capture();
    const code = await cmdInit(
      ["code", "--repo", repo, "--greenroom", greenroomDir],
      streams,
      repo,
      { GHOSTRAIL_HOME: globalDir },
    );

    expect(code).toBe(0);
    expect(await readFile(join(greenroomDir, "ghostrail.toml"), "utf8")).toContain("[factory]");
    expect(await exists(join(greenroomDir, "prompts", "resolve-issue.md"))).toBe(true);
    expect(await exists(join(repo, "ghostrail.toml"))).toBe(false);
    expect(await exists(join(repo, "prompts"))).toBe(false);
  });

  it("writes a pointer file naming the resolved greenroom directory", async () => {
    const { streams } = capture();
    await cmdInit(["code", "--repo", repo, "--greenroom", greenroomDir], streams, repo, {
      GHOSTRAIL_HOME: globalDir,
    });

    const pointer = await readFile(join(repo, ".ghostrail-config"), "utf8");
    expect(pointer.trim()).toBe(greenroomDir);
  });

  it("reports 'ok' health once the pointer resolves to a real config", async () => {
    const { streams } = capture();
    await cmdInit(["code", "--repo", repo, "--greenroom", greenroomDir], streams, repo, {
      GHOSTRAIL_HOME: globalDir,
    });

    expect(await ghostrailHealth(repo)).toBe("ok");
  });

  it("defaults to a directory under the global config dir when no path is given", async () => {
    const { streams } = capture();
    const code = await cmdInit(["code", "--repo", repo, "--greenroom"], streams, repo, {
      GHOSTRAIL_HOME: globalDir,
    });

    expect(code).toBe(0);
    const pointer = (await readFile(join(repo, ".ghostrail-config"), "utf8")).trim();
    expect(pointer.startsWith(join(globalDir, "greenroom"))).toBe(true);
    expect(await readFile(join(pointer, "ghostrail.toml"), "utf8")).toContain("[factory]");
  });

  it("converts a repo already set up the plain way, removing its local copies", async () => {
    const { streams: firstStreams } = capture();
    await cmdInit(["code", "--repo", repo], firstStreams, repo, { GHOSTRAIL_HOME: globalDir });
    expect(await exists(join(repo, "ghostrail.toml"))).toBe(true);
    expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);
    expect(await exists(join(repo, MANIFEST_FILE))).toBe(true);

    const { streams } = capture();
    const code = await cmdInit(
      ["code", "--repo", repo, "--greenroom", greenroomDir],
      streams,
      repo,
      { GHOSTRAIL_HOME: globalDir },
    );

    expect(code).toBe(0);
    expect(await exists(join(repo, "ghostrail.toml"))).toBe(false);
    expect(await exists(join(repo, "prompts"))).toBe(false);
    expect(await exists(join(repo, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(greenroomDir, "ghostrail.toml"), "utf8")).toContain("[factory]");
  });

  it("leaves a repo-local prompts/ directory alone when something else lives in it", async () => {
    const { streams: firstStreams } = capture();
    await cmdInit(["code", "--repo", repo], firstStreams, repo, { GHOSTRAIL_HOME: globalDir });
    await writeFile(join(repo, "prompts", "unrelated-note.md"), "keep me", "utf8");

    const { streams } = capture();
    await cmdInit(["code", "--repo", repo, "--greenroom", greenroomDir], streams, repo, {
      GHOSTRAIL_HOME: globalDir,
    });

    expect(await readFile(join(repo, "prompts", "unrelated-note.md"), "utf8")).toBe("keep me");
  });

  it("is idempotent: running it again on an already-greenroomed repo does not error", async () => {
    const { streams: firstStreams } = capture();
    await cmdInit(["code", "--repo", repo, "--greenroom", greenroomDir], firstStreams, repo, {
      GHOSTRAIL_HOME: globalDir,
    });

    const { streams, err } = capture();
    const code = await cmdInit(
      ["code", "--repo", repo, "--greenroom", greenroomDir],
      streams,
      repo,
      { GHOSTRAIL_HOME: globalDir },
    );

    expect(code).toBe(0);
    expect(err.join("")).toBe("");
  });

  it("rejects --greenroom combined with --update", async () => {
    const { streams, err } = capture();
    const code = await cmdInit(
      ["code", "--repo", repo, "--greenroom", greenroomDir, "--update"],
      streams,
      repo,
      { GHOSTRAIL_HOME: globalDir },
    );

    expect(code).toBe(1);
    expect(err.join("")).toContain("--greenroom cannot be combined");
  });

  it("rejects --greenroom combined with --diff", async () => {
    const { streams, err } = capture();
    const code = await cmdInit(
      ["code", "--repo", repo, "--greenroom", greenroomDir, "--diff"],
      streams,
      repo,
      { GHOSTRAIL_HOME: globalDir },
    );

    expect(code).toBe(1);
    expect(err.join("")).toContain("--greenroom cannot be combined");
  });
});

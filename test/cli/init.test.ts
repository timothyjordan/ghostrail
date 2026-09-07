import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdArtifacts, cmdInit } from "../../src/cli/commands.js";
import { STABILITY_NOTICE } from "../../src/version.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

describe("cmdInit", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("scaffolds a known template into the repo", async () => {
    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain("[factory]");
    expect(await readFile(join(repo, "prompts", "resolve-issue.md"), "utf8")).toContain(
      "result.json",
    );
  });

  it("prints the stability notice on a successful scaffold", async () => {
    const { streams, out } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);
    expect(out.join("")).toContain(STABILITY_NOTICE);
  });

  it("rejects an unknown template", async () => {
    const { streams, err } = capture();
    expect(await cmdInit(["nope"], streams, repo)).toBe(1);
    expect(err.join("")).toContain("templates:");
  });

  it("does not print the stability notice when the template is unknown", async () => {
    const { streams, out, err } = capture();
    expect(await cmdInit(["nope"], streams, repo)).toBe(1);
    expect(out.join("") + err.join("")).not.toContain(STABILITY_NOTICE);
  });

  it("requires a template name", async () => {
    const { streams } = capture();
    expect(await cmdInit([], streams, repo)).toBe(1);
  });
});

describe("cmdArtifacts", () => {
  let globalDir: string;

  beforeEach(async () => {
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-ga-"));
  });
  afterEach(async () => {
    await rm(globalDir, { recursive: true, force: true });
  });

  it("lists artifacts from the global store", async () => {
    await mkdir(join(globalDir, "artifacts"), { recursive: true });
    await writeFile(join(globalDir, "artifacts", "guide.md"), "x");
    const { streams, out } = capture();
    expect(await cmdArtifacts([], streams, { GHOSTRAIL_HOME: globalDir })).toBe(0);
    expect(out.join("")).toContain("guide.md");
  });

  it("reports an empty store", async () => {
    const { streams, out } = capture();
    expect(await cmdArtifacts([], streams, { GHOSTRAIL_HOME: globalDir })).toBe(0);
    expect(out.join("")).toContain("no artifacts");
  });
});

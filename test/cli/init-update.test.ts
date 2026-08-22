// Integration tests for `ghostrail init <template> --update`, from
// specs/template-update.spec.md. The pure functions have their own generated
// suites under test/init; what these cover is the wiring, which is where the
// two real defects were: a relocated prompt being invisible, and --update
// writing files it had no business writing.

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";
import { MANIFEST_FILE } from "../../src/init/template.js";

const TEMPLATE_DIR = fileURLToPath(new URL("../../templates/code-local/", import.meta.url));

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
  };
}

/** Every file under `dir`, repo-relative, sorted. */
async function tree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) =>
      join(e.parentPath, e.name)
        .slice(dir.length + 1)
        .split("\\")
        .join("/"),
    )
    .sort();
}

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "ghostrail-update-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

/** A config that puts its prompts somewhere other than the template's layout. */
async function writeRelocatedRepo(): Promise<void> {
  await mkdir(join(repo, "factory", "prompts"), { recursive: true });
  await writeFile(
    join(repo, "ghostrail.toml"),
    [
      "[factory]",
      'name = "t"',
      "",
      "[source]",
      'kind = "linear"',
      'team = "TJ"',
      "",
      "[agent]",
      'kind = "claude-code"',
      'prompt = "factory/prompts/resolve.md"',
      "",
      "[backend]",
      'kind = "local-worktree"',
      "",
      "[gate]",
      "commands = []",
      "",
    ].join("\n"),
    "utf8",
  );
  // A heavily customized prompt: nothing like the template, and missing the
  // placeholder the template renders.
  await writeFile(
    join(repo, "factory", "prompts", "resolve.md"),
    [
      "# Our own prompt",
      "",
      "Issue {{id}}: {{title}}",
      "",
      '- `{"status":"done","summary":"x"}`',
      "",
    ].join("\n"),
    "utf8",
  );
}

describe("init --update: sees a prompt the repo relocated", () => {
  it("follows the repo's config instead of the template's layout", async () => {
    await writeRelocatedRepo();
    const cap = capture();

    const code = await cmdInit(["code-local", "--repo", repo, "--update"], cap.streams);

    expect(code).toBe(0);
    // The repo's actual path, not the template's `prompts/resolve-issue.md`.
    expect(cap.text()).toContain("factory/prompts/resolve.md");
    expect(cap.text()).not.toContain("prompts/resolve-issue.md");
  });

  it("names the placeholder the customized prompt is missing", async () => {
    await writeRelocatedRepo();
    const cap = capture();

    await cmdInit(["code-local", "--repo", repo, "--update"], cap.streams);

    const template = await readFile(join(TEMPLATE_DIR, "prompts", "resolve-issue.md"), "utf8");
    // Only assert on a placeholder the shipped template actually uses, so this
    // test cannot rot into checking for something that was removed upstream.
    if (template.includes("{{description}}")) {
      expect(cap.text()).toContain("{{description}}");
      expect(cap.text()).toContain("signal(s) need placing");
    }
  });
});

describe("init --update: writes nothing it cannot prove is untouched", () => {
  it("leaves a repo with no manifest byte-for-byte unchanged", async () => {
    await writeRelocatedRepo();
    const before = await tree(repo);
    const prompt = join(repo, "factory", "prompts", "resolve.md");
    const contentBefore = await readFile(prompt, "utf8");

    await cmdInit(["code-local", "--repo", repo, "--update"], capture().streams);

    expect(await tree(repo)).toEqual(before);
    expect(await readFile(prompt, "utf8")).toBe(contentBefore);
    // No baseline could be adopted, so no manifest is invented either.
    expect(before).not.toContain(MANIFEST_FILE);
    expect(await tree(repo)).not.toContain(MANIFEST_FILE);
  });

  it("reports an absent file rather than scaffolding it", async () => {
    await writeRelocatedRepo();
    const cap = capture();

    await cmdInit(["code-local", "--repo", repo, "--update"], cap.streams);

    // The repo enables no respond/triage stage and has no `prompts/` dir; the
    // command must say so rather than quietly creating files.
    expect(cap.text()).toMatch(/absent|not configured/);
    expect(await tree(repo)).not.toContain("prompts/respond.md");
  });

  it("is idempotent", async () => {
    await writeRelocatedRepo();
    const first = capture();
    const second = capture();

    await cmdInit(["code-local", "--repo", repo, "--update"], first.streams);
    const afterFirst = await tree(repo);
    await cmdInit(["code-local", "--repo", repo, "--update"], second.streams);

    expect(await tree(repo)).toEqual(afterFirst);
    // Registering is a one-time side effect, so the second run says less: it
    // must not re-register a ghostrail that is already known. Everything it
    // reports about the files themselves is unchanged.
    expect(second.text()).not.toContain("registered ghostrail");
    const files = (text: string) =>
      text
        .split("\n")
        .filter((line) => !line.startsWith("registered ghostrail"))
        .join("\n");
    expect(files(second.text())).toBe(files(first.text()));
  });
});

describe("init --update: takes a file the repo never edited", () => {
  it("overwrites a file still matching its recorded baseline, and rerecords it", async () => {
    // Scaffold normally so real baselines exist, then move the template's
    // content out from under one file by editing the manifest's view of it.
    await cmdInit(["code-local", "--repo", repo], capture().streams);
    const rel = "prompts/resolve-issue.md";
    const scaffolded = await readFile(join(repo, rel), "utf8");

    // Simulate "the template changed since you scaffolded": the repo's copy is
    // stale but untouched, so its baseline still matches what is on disk.
    await writeFile(join(repo, rel), scaffolded.replace(/\n$/, "\nstale\n"), "utf8");
    const manifest = JSON.parse(await readFile(join(repo, MANIFEST_FILE), "utf8")) as {
      files: Record<string, string>;
    };
    const { createHash } = await import("node:crypto");
    manifest.files[rel] = createHash("sha256")
      .update(scaffolded.replace(/\n$/, "\nstale\n"), "utf8")
      .digest("hex");
    await writeFile(join(repo, MANIFEST_FILE), JSON.stringify(manifest, null, 2), "utf8");

    const cap = capture();
    await cmdInit(["code-local", "--repo", repo, "--update"], cap.streams);

    expect(await readFile(join(repo, rel), "utf8")).toBe(scaffolded);
    expect(cap.text()).toContain("took the template's version");
  });
});

describe("init --update: flag handling", () => {
  it.each([
    ["--force", ["code-local", "--repo", "R", "--update", "--force"]],
    ["--diff", ["code-local", "--repo", "R", "--update", "--diff"]],
  ])("refuses to be combined with %s", async (_label, argv) => {
    const cap = capture();

    const code = await cmdInit(
      argv.map((a) => (a === "R" ? repo : a)),
      cap.streams,
    );

    expect(code).toBe(1);
    expect(cap.errText()).toContain("--update");
  });

  it("names the version it compared against", async () => {
    await writeRelocatedRepo();
    const cap = capture();

    await cmdInit(["code-local", "--repo", repo, "--update"], cap.streams);

    expect(cap.text()).toContain("comparing against code-local @");
  });
});

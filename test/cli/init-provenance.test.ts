// Adversarial integration tests for the provenance behavior of `ghostrail init`,
// written from specs/template-provenance.spec.md ("Integration contract for
// `ghostrail init`") ONLY. The implementation (src/cli/commands.ts,
// src/init/template.ts) was deliberately not read while writing this file.
//
// Oracle notes:
// - sha256 hashing is reimplemented locally from the spec's prose ("sha256 of
//   the UTF-8 bytes of content, lowercase hex") rather than importing
//   hashContent, so the oracle does not depend on the implementation's own
//   hash helper.
// - The manifest JSON is read/written directly with fs + JSON.parse/stringify
//   rather than via readManifest/writeManifest, for the same reason.
// - Which template files a plain `init` actually writes is discovered at
//   runtime by diffing the repo directory before/after a run, rather than
//   hardcoded, except for "ghostrail.toml" and "prompts/resolve-issue.md"
//   which test/cli/init.test.ts and test/cli/init-existing.test.ts already
//   establish are always copied (and "README.md" is established as never
//   copied). This avoids assuming facts about respond.md / triage.md that
//   aren't pinned down anywhere we're allowed to read.

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";
import { MANIFEST_FILE } from "../../src/init/template.js";
import type { TemplateManifest } from "../../src/init/template.js";

const TEMPLATE_DIR = fileURLToPath(new URL("../../templates/code/", import.meta.url));

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

// Spec: "Returns the sha256 of the UTF-8 bytes of `content`, lowercase hex,
// 64 characters." Reimplemented here rather than imported, so the oracle
// does not come from the module under test.
function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function listFiles(dir: string): Promise<string[]> {
  const all = await readdir(dir, { recursive: true });
  const files: string[] = [];
  for (const rel of all) {
    const st = await stat(join(dir, rel));
    if (st.isFile()) files.push(rel.split(sep).join("/"));
  }
  return files.sort();
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const files = await listFiles(dir);
  const snap: Record<string, string> = {};
  for (const f of files) snap[f] = await readFile(join(dir, f), "utf8");
  return snap;
}

async function templateContent(relPath: string): Promise<string> {
  return readFile(join(TEMPLATE_DIR, relPath), "utf8");
}

/** Expected content init writes for `relPath` into `repo` (TJ-1577 derives `[factory].name`). */
async function scaffoldedContent(relPath: string, repo: string): Promise<string> {
  const raw = await templateContent(relPath);
  if (relPath !== "ghostrail.toml") return raw;
  return raw.replace(/^name = "code"$/m, `name = ${JSON.stringify(basename(repo))}`);
}

async function readManifestRaw(repo: string): Promise<TemplateManifest | undefined> {
  try {
    const raw = await readFile(join(repo, MANIFEST_FILE), "utf8");
    return JSON.parse(raw) as TemplateManifest;
  } catch {
    return undefined;
  }
}

async function writeManifestRaw(repo: string, manifest: TemplateManifest): Promise<void> {
  await writeFile(join(repo, MANIFEST_FILE), `${JSON.stringify(manifest)}\n`, "utf8");
}

/**
 * Read the manifest, failing the test if it is absent. A real runtime check
 * rather than a non-null assertion, so a missing manifest reports as itself
 * instead of a downstream `undefined` property access.
 */
async function requireManifest(repo: string): Promise<TemplateManifest> {
  const manifest = await readManifestRaw(repo);
  if (manifest === undefined) throw new Error(`expected a manifest in ${repo}`);
  return manifest;
}

const STATUS_WORDS = [
  "missing",
  "up-to-date",
  "unknown-baseline",
  "upstream-changed",
  "locally-modified",
  "conflict",
];

describe("ghostrail init: template provenance", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-provenance-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("records a baseline for every file a fresh init actually writes", async () => {
    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);

    const written = (await listFiles(repo)).filter((f) => f !== MANIFEST_FILE);
    expect(written.length).toBeGreaterThan(0);

    const manifest = await requireManifest(repo);
    expect(manifest).toBeDefined();
    expect(Object.keys(manifest.files).sort()).toEqual(written.sort());

    for (const f of written) {
      const expected = sha256(await scaffoldedContent(f, repo));
      expect(manifest.files[f]).toBe(expected);
    }
  });

  it("gives no manifest entry to a file skipped because it already existed and differs, while a sibling that was actually written still gets one", async () => {
    await mkdir(join(repo, "prompts"), { recursive: true });
    await writeFile(join(repo, "prompts", "resolve-issue.md"), "// USER EDITED\n", "utf8");

    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);

    // The user's edit must survive untouched.
    expect(await readFile(join(repo, "prompts", "resolve-issue.md"), "utf8")).toBe(
      "// USER EDITED\n",
    );

    const manifest = await requireManifest(repo);
    expect(manifest).toBeDefined();
    expect(manifest.files["prompts/resolve-issue.md"]).toBeUndefined();

    // ghostrail.toml did not pre-exist, so it was actually written and must
    // have a recorded baseline.
    expect(manifest.files["ghostrail.toml"]).toBe(
      sha256(await scaffoldedContent("ghostrail.toml", repo)),
    );
  });

  it("adopts a baseline for a skipped file whose content is byte-identical to the template (late adoption)", async () => {
    const toml = await templateContent("ghostrail.toml");
    await writeFile(join(repo, "ghostrail.toml"), toml, "utf8");

    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);

    const manifest = await requireManifest(repo);
    expect(manifest).toBeDefined();
    expect(manifest.files["ghostrail.toml"]).toBe(sha256(toml));
  });

  it("never overwrites a baseline already recorded in the manifest, even via adoption", async () => {
    const toml = await templateContent("ghostrail.toml");
    await writeFile(join(repo, "ghostrail.toml"), toml, "utf8");

    const wrongButRecorded = sha256("this-hash-is-deliberately-wrong-but-already-recorded");
    await writeManifestRaw(repo, {
      template: "code",
      version: "0.0.0-test",
      files: { "ghostrail.toml": wrongButRecorded },
    });

    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);

    const manifest = await requireManifest(repo);
    expect(manifest).toBeDefined();
    // The recorded (wrong) fact must survive; adoption must not clobber it,
    // even though the file on disk currently matches the template exactly.
    expect(manifest.files["ghostrail.toml"]).toBe(wrongButRecorded);
  });

  it("gives every file --force overwrites a fresh baseline, replacing any stale recorded one", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "STALE CONTENT\n", "utf8");
    const staleBaseline = sha256("some-old-baseline-that-no-longer-applies");
    await writeManifestRaw(repo, {
      template: "code",
      version: "0.0.0-test",
      files: { "ghostrail.toml": staleBaseline },
    });

    const { streams } = capture();
    expect(await cmdInit(["code", "--force"], streams, repo)).toBe(0);

    const toml = await scaffoldedContent("ghostrail.toml", repo);
    expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toBe(toml);

    const manifest = await requireManifest(repo);
    expect(manifest).toBeDefined();
    expect(manifest.files["ghostrail.toml"]).toBe(sha256(toml));
    expect(manifest.files["ghostrail.toml"]).not.toBe(staleBaseline);
  });

  it("--diff is read-only and idempotent on a repo that has already been initialized", async () => {
    const { streams } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);

    const before = await snapshot(repo);
    expect(Object.keys(before).length).toBeGreaterThan(0);

    const { streams: s1 } = capture();
    expect(await cmdInit(["code", "--diff"], s1, repo)).toBe(0);
    expect(await snapshot(repo)).toEqual(before);

    const { streams: s2 } = capture();
    expect(await cmdInit(["code", "--diff"], s2, repo)).toBe(0);
    expect(await snapshot(repo)).toEqual(before);
  });

  it("--diff is read-only on a repo that was never initialized (does not create a manifest)", async () => {
    const before = await snapshot(repo);
    expect(Object.keys(before).length).toBe(0);

    const { streams } = capture();
    expect(await cmdInit(["code", "--diff"], streams, repo)).toBe(0);
    expect(await snapshot(repo)).toEqual(before);

    const { streams: s2 } = capture();
    expect(await cmdInit(["code", "--diff"], s2, repo)).toBe(0);
    expect(await snapshot(repo)).toEqual(before);
  });

  it("--diff exits 0 when template files are entirely missing from the repo", async () => {
    const { streams } = capture();
    expect(await cmdInit(["code", "--diff"], streams, repo)).toBe(0);
  });

  it("--diff exits 0 when a file is in conflict (both baseline and template diverged from current)", async () => {
    const { streams } = capture();
    await cmdInit(["code"], streams, repo);

    await writeFile(join(repo, "ghostrail.toml"), "LOCALLY EDITED AFTER INIT\n", "utf8");
    const manifest = await requireManifest(repo);
    const fakeBaseline = sha256("a-baseline-that-matches-neither-current-nor-template");
    await writeManifestRaw(repo, {
      ...manifest,
      files: { ...manifest.files, "ghostrail.toml": fakeBaseline },
    });

    const { streams: s2 } = capture();
    expect(await cmdInit(["code", "--diff"], s2, repo)).toBe(0);
  });

  it("--diff exits 0 when everything is up to date", async () => {
    const { streams } = capture();
    await cmdInit(["code"], streams, repo);

    const { streams: s2 } = capture();
    expect(await cmdInit(["code", "--diff"], s2, repo)).toBe(0);
  });

  it("--diff combined with --force is a usage error and writes nothing, even on an empty repo", async () => {
    const { streams, err } = capture();
    const code = await cmdInit(["code", "--diff", "--force"], streams, repo);
    expect(code).not.toBe(0);
    expect(err.join("").length).toBeGreaterThan(0);
    expect(await listFiles(repo)).toEqual([]);
  });

  it("--diff combined with --force is a usage error and changes nothing in an already-initialized repo", async () => {
    const { streams } = capture();
    await cmdInit(["code"], streams, repo);
    const before = await snapshot(repo);

    const { streams: s2, err } = capture();
    const code = await cmdInit(["code", "--diff", "--force"], s2, repo);
    expect(code).not.toBe(0);
    expect(err.join("").length).toBeGreaterThan(0);
    expect(await snapshot(repo)).toEqual(before);
  });

  it("does not present a manifest with an empty files map as provenance (identical report to no manifest at all)", async () => {
    // Repo X: no manifest at all.
    const repoX = await mkdtemp(join(tmpdir(), "ghostrail-init-provenance-x-"));
    // Repo Y: a manifest exists, but its files map is empty.
    const repoY = await mkdtemp(join(tmpdir(), "ghostrail-init-provenance-y-"));
    try {
      const custom = "CUSTOM UNRELATED CONTENT\n";
      await writeFile(join(repoX, "ghostrail.toml"), custom, "utf8");
      await writeFile(join(repoY, "ghostrail.toml"), custom, "utf8");
      await writeManifestRaw(repoY, { template: "code", version: "0.0.0-test", files: {} });

      const x = capture();
      const y = capture();
      expect(await cmdInit(["code", "--diff"], x.streams, repoX)).toBe(0);
      expect(await cmdInit(["code", "--diff"], y.streams, repoY)).toBe(0);

      // The only meaningful difference between the two repos is the presence
      // of a manifest that records zero baselines. Per spec, "the header and
      // the late-adoption hint key off whether any baseline was found for the
      // files being reported, not off manifest presence" -- so the reports
      // must be indistinguishable, modulo the repo path itself appearing in
      // the output (the two repos necessarily live at different tmp paths).
      const normalize = (text: string) =>
        text.split(repoX).join("<repo>").split(repoY).join("<repo>");
      expect(normalize(y.out.join(""))).toBe(normalize(x.out.join("")));
      expect(normalize(y.err.join(""))).toBe(normalize(x.err.join("")));
    } finally {
      await rm(repoX, { recursive: true, force: true });
      await rm(repoY, { recursive: true, force: true });
    }
  });

  it("rejects an unknown template and writes nothing", async () => {
    const { streams } = capture();
    const code = await cmdInit(["nope"], streams, repo);
    expect(code).not.toBe(0);
    expect(await listFiles(repo)).toEqual([]);
  });

  it("rejects an unknown template with --diff and writes nothing", async () => {
    const { streams } = capture();
    const code = await cmdInit(["nope", "--diff"], streams, repo);
    expect(code).not.toBe(0);
    expect(await listFiles(repo)).toEqual([]);
  });

  it("never classifies or diffs the manifest file itself as a reported row", async () => {
    const { streams } = capture();
    await cmdInit(["code"], streams, repo);

    const { streams: s2, out } = capture();
    expect(await cmdInit(["code", "--diff"], s2, repo)).toBe(0);

    const text = out.join("");
    expect(text.length).toBeGreaterThan(0);
    // Sanity: the report is non-trivial and does mention at least one real
    // template file.
    expect(text).toContain("ghostrail.toml");

    const lines = text.split("\n").filter((l) => l.includes(MANIFEST_FILE));
    for (const line of lines) {
      for (const word of STATUS_WORDS) {
        expect(line).not.toContain(word);
      }
    }
  });

  it("--diff prints statuses and the shipped template's absolute path, never the differing file's own content", async () => {
    const unique = "UNIQUE_MARKER_CONTENT_zzz123_should_never_be_echoed\n";
    await writeFile(join(repo, "ghostrail.toml"), unique, "utf8");

    const { streams, out, err } = capture();
    expect(await cmdInit(["code", "--diff"], streams, repo)).toBe(0);

    const text = out.join("") + err.join("");
    expect(text).not.toContain("UNIQUE_MARKER_CONTENT_zzz123_should_never_be_echoed");
    // The status is not up-to-date (current differs from template, no
    // baseline), so the absolute path of the shipped template file must be
    // printed. The template file lives under a directory literally named
    // "templates/code", so any correct absolute path to it must
    // contain that suffix.
    expect(text).toMatch(/\/templates\/code\/ghostrail\.toml/);
  });
});

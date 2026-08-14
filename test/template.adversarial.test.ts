import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type FileStatus,
  MANIFEST_FILE,
  type TemplateManifest,
  classify,
  hashContent,
  mergeManifest,
  readManifest,
  writeManifest,
} from "../src/init/template.js";

/** Independent sha256 oracle derived directly from the spec text ("sha256 of the
 * UTF-8 bytes of content, lowercase hex"), not from reading the implementation. */
function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

const ALL_STATUSES: readonly FileStatus[] = [
  "missing",
  "up-to-date",
  "unknown-baseline",
  "upstream-changed",
  "locally-modified",
  "conflict",
];

/** Reference classify, transcribed directly from the spec's decision table
 * (order matters), used as an independent oracle for the exhaustive matrix test. */
function referenceClassify(
  current: string | undefined,
  template: string,
  baseline: string | undefined,
): FileStatus {
  if (current === undefined) return "missing";
  if (current === template) return "up-to-date";
  if (baseline === undefined) return "unknown-baseline";
  if (baseline === current) return "upstream-changed";
  if (baseline === template) return "locally-modified";
  return "conflict";
}

const tempDirs: string[] = [];

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-template-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("hashContent (adversarial, spec-only)", () => {
  it("returns a 64-character lowercase hex string", () => {
    const result = hashContent("hello world");
    expect(result).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches an independently computed sha256 of the UTF-8 bytes", () => {
    expect(hashContent("hello world")).toBe(sha256("hello world"));
  });

  it("is deterministic: equal input yields equal output", () => {
    expect(hashContent("same content")).toBe(hashContent("same content"));
  });

  it("different input yields different output", () => {
    expect(hashContent("content a")).not.toBe(hashContent("content b"));
  });

  it("the empty string is a valid input and hashes to a normal 64-character digest", () => {
    const result = hashContent("");
    expect(result).toMatch(/^[0-9a-f]{64}$/);
    expect(result).toBe(sha256(""));
  });

  it("does not normalize a trailing newline: content differing only by trailing newline hashes differently", () => {
    expect(hashContent("line one\nline two")).not.toBe(hashContent("line one\nline two\n"));
  });

  it("does not normalize line endings: LF vs CRLF hash differently", () => {
    expect(hashContent("a\nb\nc")).not.toBe(hashContent("a\r\nb\r\nc"));
  });

  it("hashes UTF-8 bytes, not UTF-16 code units, for multi-byte characters", () => {
    const withEmoji = "template 🚀 file";
    expect(hashContent(withEmoji)).toBe(sha256(withEmoji));
    expect(hashContent(withEmoji)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is case-sensitive as content: differently-cased strings hash differently", () => {
    expect(hashContent("Abc")).not.toBe(hashContent("abc"));
  });

  it("whitespace-only content hashes to a valid distinct digest", () => {
    const result = hashContent("   \t  ");
    expect(result).toMatch(/^[0-9a-f]{64}$/);
    expect(result).not.toBe(hashContent(""));
  });
});

describe("classify (adversarial, spec-only)", () => {
  describe("case 1: current is undefined -> missing, regardless of the other two", () => {
    it("current undefined, baseline undefined", () => {
      expect(classify(undefined, "T", undefined)).toBe("missing");
    });
    it("current undefined, baseline equals template (case 1 still wins over case 5)", () => {
      expect(classify(undefined, "T", "T")).toBe("missing");
    });
    it("current undefined, baseline is some other value (case 1 still wins over case 6)", () => {
      expect(classify(undefined, "T", "B")).toBe("missing");
    });
  });

  describe("case 2: current === template -> up-to-date, regardless of baseline", () => {
    it("baseline undefined (case 2 beats case 3)", () => {
      expect(classify("T", "T", undefined)).toBe("up-to-date");
    });
    it("baseline equal to both current and template", () => {
      expect(classify("T", "T", "T")).toBe("up-to-date");
    });
    it("baseline present but unrelated to current/template", () => {
      expect(classify("T", "T", "OTHER")).toBe("up-to-date");
    });
  });

  describe("case 3: baseline undefined and current differs from template -> unknown-baseline", () => {
    it("plain divergence with no baseline", () => {
      expect(classify("C", "T", undefined)).toBe("unknown-baseline");
    });
  });

  describe("case 4: baseline === current (and current !== template) -> upstream-changed", () => {
    it("local copy matches the recorded baseline; template moved on", () => {
      expect(classify("C", "T", "C")).toBe("upstream-changed");
    });
  });

  describe("case 5: baseline === template (and current !== template) -> locally-modified", () => {
    it("template unchanged since baseline; local copy diverged", () => {
      expect(classify("C", "T", "T")).toBe("locally-modified");
    });
  });

  describe("case 6: otherwise -> conflict", () => {
    it("current, template, and baseline are three distinct values", () => {
      expect(classify("C", "T", "B")).toBe("conflict");
    });
  });

  describe("falsy-value traps: empty string is a defined value, not equivalent to undefined", () => {
    it('current = "" is NOT treated as missing (only current === undefined triggers case 1)', () => {
      expect(classify("", "T", undefined)).toBe("unknown-baseline");
    });
    it('current = "" that equals template is up-to-date, not missing', () => {
      expect(classify("", "", undefined)).toBe("up-to-date");
    });
    it('baseline = "" is NOT treated as undefined (only baseline === undefined triggers case 3)', () => {
      // current differs from template, baseline is the empty string (defined),
      // and baseline matches neither current nor template -> conflict, not unknown-baseline.
      expect(classify("C", "T", "")).toBe("conflict");
    });
    it('baseline = "" that happens to equal current -> upstream-changed', () => {
      expect(classify("", "T", "")).toBe("upstream-changed");
    });
  });

  it("never throws for a variety of odd string inputs", () => {
    const oddValues = [undefined, "", "a".repeat(500), "🚀", "null", "undefined"];
    for (const current of oddValues) {
      for (const baseline of oddValues) {
        for (const template of ["T", ""]) {
          expect(() => classify(current, template, baseline)).not.toThrow();
        }
      }
    }
  });

  describe("exhaustive precedence matrix against a spec-transcribed reference", () => {
    const currentPool: (string | undefined)[] = [undefined, "", "A", "B"];
    const templatePool: string[] = ["A", "B"];
    const baselinePool: (string | undefined)[] = [undefined, "", "A", "B"];

    const combos: Array<[string | undefined, string, string | undefined]> = [];
    for (const c of currentPool) {
      for (const t of templatePool) {
        for (const b of baselinePool) {
          combos.push([c, t, b]);
        }
      }
    }

    it.each(combos)(
      "classify(%j, %j, %j) matches the spec's decision table and is one of the six statuses",
      (current, template, baseline) => {
        const result = classify(current, template, baseline);
        expect(ALL_STATUSES).toContain(result);
        expect(result).toBe(referenceClassify(current, template, baseline));
      },
    );
  });
});

describe("mergeManifest (adversarial, spec-only)", () => {
  it("existing undefined -> { template, version, files: { ...written } }", () => {
    const written = { "a.txt": "hash-a", "b.txt": "hash-b" };
    const result = mergeManifest(undefined, "code-local", "1.2.3", written);
    expect(result).toEqual({
      template: "code-local",
      version: "1.2.3",
      files: { "a.txt": "hash-a", "b.txt": "hash-b" },
    });
  });

  it("existing undefined and written empty -> files is an empty object", () => {
    const result = mergeManifest(undefined, "code-local", "1.0.0", {});
    expect(result).toEqual({
      template: "code-local",
      version: "1.0.0",
      files: {},
    });
  });

  it("written layers on top of existing.files: unshared entries preserved, shared entries take written's value", () => {
    const existing: TemplateManifest = {
      template: "old-template",
      version: "0.9.0",
      files: { "a.txt": "old-a", "b.txt": "old-b" },
    };
    const written = { "b.txt": "new-b", "c.txt": "new-c" };
    const result = mergeManifest(existing, "code-local", "1.0.0", written);
    expect(result.files).toEqual({
      "a.txt": "old-a",
      "b.txt": "new-b",
      "c.txt": "new-c",
    });
  });

  it("an empty written with an existing manifest preserves existing files, but retargets template and version", () => {
    const existing: TemplateManifest = {
      template: "old-template",
      version: "0.9.0",
      files: { "a.txt": "old-a", "b.txt": "old-b" },
    };
    const result = mergeManifest(existing, "new-template", "2.0.0", {});
    expect(result).toEqual({
      template: "new-template",
      version: "2.0.0",
      files: { "a.txt": "old-a", "b.txt": "old-b" },
    });
  });

  it("version is set unconditionally from the argument, even when it differs from existing.version", () => {
    const existing: TemplateManifest = {
      template: "t",
      version: "0.0.1",
      files: {},
    };
    const result = mergeManifest(existing, "t", "9.9.9", {});
    expect(result.version).toBe("9.9.9");
  });

  it("template is set unconditionally from the argument: retargeting to a different template", () => {
    const existing: TemplateManifest = {
      template: "code-local",
      version: "1.0.0",
      files: { "a.txt": "hash-a" },
    };
    const result = mergeManifest(existing, "code-remote", "1.0.0", {});
    expect(result.template).toBe("code-remote");
  });

  it("is pure: does not mutate the existing manifest argument", () => {
    const existing: TemplateManifest = {
      template: "old",
      version: "0.1.0",
      files: { "a.txt": "old-a" },
    };
    const existingSnapshot = JSON.parse(JSON.stringify(existing));
    mergeManifest(existing, "new", "0.2.0", { "a.txt": "new-a", "b.txt": "new-b" });
    expect(existing).toEqual(existingSnapshot);
  });

  it("is pure: does not mutate the written argument", () => {
    const existing: TemplateManifest = {
      template: "old",
      version: "0.1.0",
      files: { "a.txt": "old-a" },
    };
    const written = { "a.txt": "new-a" };
    const writtenSnapshot = JSON.parse(JSON.stringify(written));
    mergeManifest(existing, "new", "0.2.0", written);
    expect(written).toEqual(writtenSnapshot);
  });

  it("is pure with existing undefined: does not mutate the written argument", () => {
    const written = { "a.txt": "hash-a" };
    const writtenSnapshot = JSON.parse(JSON.stringify(written));
    mergeManifest(undefined, "t", "1.0.0", written);
    expect(written).toEqual(writtenSnapshot);
  });

  it("handles colliding / oddly-shaped keys: dotted and nested-path keys merge correctly", () => {
    const existing: TemplateManifest = {
      template: "t",
      version: "1.0.0",
      files: {
        "ghostrail.template.json": "hash-manifest",
        "dir/sub/file.md": "hash-nested-old",
        "a.b.c.txt": "hash-dotted-old",
      },
    };
    const written = {
      "dir/sub/file.md": "hash-nested-new",
      "dir/sub/other.md": "hash-other-new",
    };
    const result = mergeManifest(existing, "t", "1.1.0", written);
    expect(result.files).toEqual({
      "ghostrail.template.json": "hash-manifest",
      "dir/sub/file.md": "hash-nested-new",
      "dir/sub/other.md": "hash-other-new",
      "a.b.c.txt": "hash-dotted-old",
    });
  });
});

describe("readManifest (adversarial, spec-only)", () => {
  it("returns undefined when the manifest file does not exist", async () => {
    const dir = await makeTempRepo();
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the repo directory itself does not exist", async () => {
    const dir = join(tmpdir(), "ghostrail-template-does-not-exist-at-all");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "returns undefined when the manifest file is not readable",
    async () => {
      const dir = await makeTempRepo();
      const path = join(dir, MANIFEST_FILE);
      await writeFile(
        path,
        `${JSON.stringify({ template: "t", version: "1.0.0", files: {} })}\n`,
        "utf8",
      );
      await chmod(path, 0o000);
      await expect(readManifest(dir)).resolves.toBeUndefined();
    },
  );

  it("returns undefined when the content is not valid JSON", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "{ not valid json", "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the parsed value is null", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "null", "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the parsed value is an array", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "[]", "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the parsed value is a number scalar", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "42", "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the parsed value is a string scalar", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), '"hello"', "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when the parsed value is a boolean scalar", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "true", "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when template is missing", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ version: "1.0.0", files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when template is not a string (number)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: 123, version: "1.0.0", files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when template is not a string (null)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: null, version: "1.0.0", files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when template is not a string (array)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: ["t"], version: "1.0.0", files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when version is missing", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify({ template: "t", files: {} }), "utf8");
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when version is not a string (boolean)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: true, files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when version is not a string (object)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: { major: 1 }, files: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when files is missing", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0" }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when files is not an object (string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: "nope" }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when files is an array", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: [] }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when a files value is a number (not a string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: { "a.txt": 123 } }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when a files value is a boolean (not a string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: { "a.txt": true } }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when a files value is an object (not a string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: { "a.txt": {} } }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("returns undefined when a files value is an array (not a string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: { "a.txt": ["x"] } }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("rejects the whole manifest (not just the bad entry) when only one of several files values is non-string", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        template: "t",
        version: "1.0.0",
        files: { "a.txt": "hash-a", "b.txt": "hash-b", "c.txt": 999 },
      }),
      "utf8",
    );
    await expect(readManifest(dir)).resolves.toBeUndefined();
  });

  it("accepts an empty string as a valid template value (empty string is still a string)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "", version: "1.0.0", files: {} }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result?.template).toBe("");
  });

  it("accepts an empty string as a valid version value", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "", files: {} }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result?.version).toBe("");
  });

  it("accepts an empty string as a valid files value", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: { "a.txt": "" } }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result?.files).toEqual({ "a.txt": "" });
  });

  it("accepts a manifest with an empty files map (does not reject it)", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: {} }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result).toMatchObject({ template: "t", version: "1.0.0", files: {} });
  });

  it("tolerates extra unrecognized top-level keys and still reads the three known fields", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        template: "t",
        version: "1.0.0",
        files: { "a.txt": "hash-a" },
        someFutureField: { nested: true },
      }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result).toMatchObject({
      template: "t",
      version: "1.0.0",
      files: { "a.txt": "hash-a" },
    });
  });

  it("correctly parses files keys containing dots and nested paths", async () => {
    const dir = await makeTempRepo();
    const files = {
      "a.b.c.txt": "hash-1",
      "dir/sub/file.md": "hash-2",
      ".hidden/file": "hash-3",
    };
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result?.files).toEqual(files);
  });

  it("successfully reads a well-formed manifest with matching field values", async () => {
    const dir = await makeTempRepo();
    const manifest = {
      template: "code-local",
      version: "0.3.0",
      files: { "AGENTS.md": sha256("agents content"), "ghostrail.toml": sha256("toml content") },
    };
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest), "utf8");
    const result = await readManifest(dir);
    expect(result).toMatchObject(manifest);
  });

  // Was SPEC-AMBIGUITY, now pinned: the spec rejects `files: null` exactly like
  // a null top-level value, because typeof null === "object" would otherwise
  // let it past a naive object check.
  it("rejects a manifest whose files is null", async () => {
    const dir = await makeTempRepo();
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({ template: "t", version: "1.0.0", files: null }),
      "utf8",
    );
    const result = await readManifest(dir);
    expect(result).toBeUndefined();
  });
});

describe("writeManifest (adversarial, spec-only)", () => {
  it("creates the manifest file when absent", async () => {
    const dir = await makeTempRepo();
    const manifest: TemplateManifest = {
      template: "code-local",
      version: "1.0.0",
      files: { "a.txt": "hash-a" },
    };
    await writeManifest(dir, manifest);
    const raw = await readFile(join(dir, MANIFEST_FILE), "utf8");
    expect(raw.length).toBeGreaterThan(0);
  });

  it("writes valid JSON with a trailing newline", async () => {
    const dir = await makeTempRepo();
    const manifest: TemplateManifest = {
      template: "code-local",
      version: "1.0.0",
      files: { "a.txt": "hash-a" },
    };
    await writeManifest(dir, manifest);
    const raw = await readFile(join(dir, MANIFEST_FILE), "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(JSON.parse(raw)).toEqual(manifest);
  });

  it("replaces the file if one is already present", async () => {
    const dir = await makeTempRepo();
    const manifestA: TemplateManifest = {
      template: "template-a",
      version: "1.0.0",
      files: { "a.txt": "hash-a" },
    };
    const manifestB: TemplateManifest = {
      template: "template-b",
      version: "2.0.0",
      files: { "b.txt": "hash-b" },
    };
    await writeManifest(dir, manifestA);
    await writeManifest(dir, manifestB);
    const raw = await readFile(join(dir, MANIFEST_FILE), "utf8");
    expect(JSON.parse(raw)).toEqual(manifestB);
  });

  it("replaces arbitrary pre-existing (non-manifest) content at the manifest path", async () => {
    const dir = await makeTempRepo();
    await writeFile(join(dir, MANIFEST_FILE), "not even json {{{", "utf8");
    const manifest: TemplateManifest = {
      template: "t",
      version: "1.0.0",
      files: {},
    };
    await writeManifest(dir, manifest);
    const raw = await readFile(join(dir, MANIFEST_FILE), "utf8");
    expect(JSON.parse(raw)).toEqual(manifest);
  });

  it("round-trips: reading back a manifest that was just written is deep-equal to what was written", async () => {
    const dir = await makeTempRepo();
    const manifest: TemplateManifest = {
      template: "code-local",
      version: "1.4.2",
      files: {
        "AGENTS.md": sha256("agents"),
        "dir/sub/file.md": sha256("nested"),
        "a.b.c.txt": sha256("dotted"),
      },
    };
    await writeManifest(dir, manifest);
    const result = await readManifest(dir);
    expect(result).toEqual(manifest);
  });

  it("round-trips a manifest with an empty files map", async () => {
    const dir = await makeTempRepo();
    const manifest: TemplateManifest = {
      template: "code-local",
      version: "1.0.0",
      files: {},
    };
    await writeManifest(dir, manifest);
    const result = await readManifest(dir);
    expect(result).toEqual(manifest);
  });

  it("round-trips a manifest whose file hash values were produced by hashContent, including an empty-content hash", async () => {
    const dir = await makeTempRepo();
    const manifest: TemplateManifest = {
      template: "code-local",
      version: "1.0.0",
      files: {
        "empty.txt": hashContent(""),
        "normal.txt": hashContent("some file content\n"),
      },
    };
    await writeManifest(dir, manifest);
    const result = await readManifest(dir);
    expect(result).toEqual(manifest);
  });
});

describe("integration: hashContent + classify pipeline (spec-only)", () => {
  it("identical current and template content classifies as up-to-date even with no baseline recorded", () => {
    const content = "shared content";
    const current = hashContent(content);
    const template = hashContent(content);
    expect(classify(current, template, undefined)).toBe("up-to-date");
  });

  it("current content differing from template with no baseline classifies as unknown-baseline", () => {
    const current = hashContent("what the user has now");
    const template = hashContent("what the template ships");
    expect(classify(current, template, undefined)).toBe("unknown-baseline");
  });

  it("current matching a recorded baseline that differs from the (updated) template classifies as upstream-changed", () => {
    const originalContent = "v1 template content";
    const newTemplateContent = "v2 template content";
    const baseline = hashContent(originalContent);
    const current = hashContent(originalContent); // user never touched the file
    const template = hashContent(newTemplateContent); // template moved on
    expect(classify(current, template, baseline)).toBe("upstream-changed");
  });

  it("current diverging from a baseline that still matches the template classifies as locally-modified", () => {
    const templateContent = "template content, unchanged";
    const baseline = hashContent(templateContent);
    const template = hashContent(templateContent);
    const current = hashContent("user edited this file");
    expect(classify(current, template, baseline)).toBe("locally-modified");
  });
});

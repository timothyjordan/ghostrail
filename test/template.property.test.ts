import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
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

// ---------------------------------------------------------------------------
// Arbitraries, derived only from the spec's stated domains.
// ---------------------------------------------------------------------------

// "sha256 hex strings as produced by hashContent": lowercase hex, 64 chars.
const hexCharArb = fc.constantFrom(..."0123456789abcdef".split(""));
const hex64Arb: fc.Arbitrary<string> = fc
  .array(hexCharArb, { minLength: 64, maxLength: 64 })
  .map((cs) => cs.join(""));

// A small shared pool of hash-like strings so that equality-driven branches
// (up-to-date / upstream-changed / locally-modified / conflict) actually get
// exercised, rather than being astronomically unlikely under pure fc.string
// randomness over a 64-hex-char space. Each pool member is itself a valid
// "hash-like string" per the spec's stated domain for classify's arguments.
const POOL = ["1".repeat(64), "2".repeat(64), "3".repeat(64)] as const;
const poolHashArb = fc.constantFrom(...POOL);
const definedOrUndefined = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> =>
  fc.option(arb, { nil: undefined });

const STATUSES: readonly FileStatus[] = [
  "missing",
  "up-to-date",
  "unknown-baseline",
  "upstream-changed",
  "locally-modified",
  "conflict",
];

// Direct transcription of the spec's decision table (## `classify`), not of
// any implementation.
function classifyOracle(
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

const genericStringArb = fc.string();
const filesArb = fc.dictionary(genericStringArb, genericStringArb);
const manifestArb: fc.Arbitrary<TemplateManifest> = fc.record({
  template: genericStringArb,
  version: genericStringArb,
  files: filesArb,
});

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "template-provenance-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// hashContent
// ---------------------------------------------------------------------------

describe("hashContent", () => {
  it("computes the sha256 of the UTF-8 bytes, lowercase hex (spec's stated formula)", () => {
    fc.assert(
      fc.property(genericStringArb, (content) => {
        const expected = createHash("sha256").update(content, "utf8").digest("hex");
        expect(hashContent(content)).toBe(expected);
      }),
      { numRuns: 40, seed: 20260814 },
    );
  });

  it("is deterministic: equal input always yields equal output", () => {
    fc.assert(
      fc.property(genericStringArb, (content) => {
        expect(hashContent(content)).toBe(hashContent(content));
      }),
      { numRuns: 30, seed: 20260814 },
    );
  });

  it("always returns 64 lowercase hex characters", () => {
    fc.assert(
      fc.property(genericStringArb, (content) => {
        expect(hashContent(content)).toMatch(/^[0-9a-f]{64}$/);
      }),
      { numRuns: 30, seed: 20260814 },
    );
  });

  it("distinct inputs give distinct outputs", () => {
    fc.assert(
      fc.property(genericStringArb, genericStringArb, (a, b) => {
        fc.pre(a !== b);
        expect(hashContent(a)).not.toBe(hashContent(b));
      }),
      { numRuns: 40, seed: 20260814 },
    );
  });

  it("the empty string is a valid input and hashes to a normal 64-character digest", () => {
    expect(hashContent("")).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ---------------------------------------------------------------------------
// classify
// ---------------------------------------------------------------------------

describe("classify", () => {
  it("is total: never throws, and always returns one of the six documented statuses", () => {
    fc.assert(
      fc.property(
        definedOrUndefined(hex64Arb),
        hex64Arb,
        definedOrUndefined(hex64Arb),
        (current, template, baseline) => {
          let result: FileStatus | undefined;
          expect(() => {
            result = classify(current, template, baseline);
          }).not.toThrow();
          expect(STATUSES).toContain(result);
        },
      ),
      { numRuns: 50, seed: 20260814 },
    );
  });

  it("cases are mutually exclusive and ordered per the spec's decision table", () => {
    fc.assert(
      fc.property(
        definedOrUndefined(poolHashArb),
        poolHashArb,
        definedOrUndefined(poolHashArb),
        (current, template, baseline) => {
          expect(classify(current, template, baseline)).toBe(
            classifyOracle(current, template, baseline),
          );
        },
      ),
      { numRuns: 50, seed: 20260814 },
    );
  });

  it("case 1 (missing) takes precedence over all other cases, including when baseline is absent", () => {
    fc.assert(
      fc.property(poolHashArb, definedOrUndefined(poolHashArb), (template, baseline) => {
        expect(classify(undefined, template, baseline)).toBe("missing");
      }),
      { numRuns: 30, seed: 20260814 },
    );
  });

  it("case 2 (up-to-date) takes precedence over case 3 (unknown-baseline) when current equals template", () => {
    fc.assert(
      fc.property(hex64Arb, (template) => {
        // current === template, baseline undefined: still up-to-date, not
        // unknown-baseline, per "Case 2 takes precedence over case 3".
        expect(classify(template, template, undefined)).toBe("up-to-date");
      }),
      { numRuns: 25, seed: 20260814 },
    );
  });
});

// ---------------------------------------------------------------------------
// mergeManifest
// ---------------------------------------------------------------------------

describe("mergeManifest", () => {
  it("is pure, layers written over existing.files, and sets template/version from the arguments", () => {
    fc.assert(
      fc.property(
        definedOrUndefined(manifestArb),
        genericStringArb,
        genericStringArb,
        filesArb,
        (existing, template, version, written) => {
          const existingSnapshot =
            existing === undefined ? undefined : JSON.parse(JSON.stringify(existing));
          const writtenSnapshot = JSON.parse(JSON.stringify(written));

          const result = mergeManifest(existing, template, version, written);

          // Purity: neither argument was mutated.
          expect(existing).toEqual(existingSnapshot);
          expect(written).toEqual(writtenSnapshot);

          // template/version always come from the arguments.
          expect(result.template).toBe(template);
          expect(result.version).toBe(version);

          // files = existing.files with written layered on top.
          expect(result.files).toEqual({ ...(existing?.files ?? {}), ...written });
        },
      ),
      { numRuns: 40, seed: 20260814 },
    );
  });

  it("when existing is undefined, yields { template, version, files: { ...written } }", () => {
    fc.assert(
      fc.property(genericStringArb, genericStringArb, filesArb, (template, version, written) => {
        const result = mergeManifest(undefined, template, version, written);
        expect(result).toEqual({ template, version, files: { ...written } });
      }),
      { numRuns: 30, seed: 20260814 },
    );
  });

  it("an empty written is valid: yields existing's files unchanged under the new template/version", () => {
    fc.assert(
      fc.property(
        manifestArb,
        genericStringArb,
        genericStringArb,
        (existing, template, version) => {
          const result = mergeManifest(existing, template, version, {});
          expect(result).toEqual({ template, version, files: { ...existing.files } });
        },
      ),
      { numRuns: 25, seed: 20260814 },
    );
  });
});

// ---------------------------------------------------------------------------
// writeManifest / readManifest
// ---------------------------------------------------------------------------

describe("writeManifest / readManifest", () => {
  it("round-trips to a deep-equal manifest for arbitrary valid manifests", async () => {
    await fc.assert(
      fc.asyncProperty(
        genericStringArb,
        genericStringArb,
        filesArb,
        async (template, version, files) => {
          await withTempDir(async (dir) => {
            const manifest: TemplateManifest = { template, version, files };
            await writeManifest(dir, manifest);
            const readBack = await readManifest(dir);
            expect(readBack).toEqual(manifest);
          });
        },
      ),
      { numRuns: 25, seed: 20260814 },
    );
  });

  it("readManifest returns undefined when the manifest file does not exist", async () => {
    await withTempDir(async (dir) => {
      expect(await readManifest(dir)).toBeUndefined();
    });
  });

  it("readManifest returns undefined for every malformed manifest shape", async () => {
    const validBaseArb = fc.record({
      template: genericStringArb,
      version: genericStringArb,
      files: filesArb,
    });
    // Used both for "parsed value is not an object / is null / is an array"
    // (top level) and "not a string" (template/version): every member of
    // this arbitrary is simultaneously non-object-or-null-or-array AND not
    // a string, so it is valid for both purposes per the spec's wording.
    const nonStringNonObjectArb = fc.oneof(
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(genericStringArb),
    );
    // "not an object, or is an array" per the spec's exact phrasing for
    // files. (files: null is deliberately excluded here; see the
    // SPEC-AMBIGUITY test below.)
    const filesWrongShapeArb = fc.oneof(
      fc.integer(),
      fc.boolean(),
      genericStringArb,
      fc.array(genericStringArb),
    );

    const malformedArb: fc.Arbitrary<string> = fc.oneof(
      // Parsed value is not an object, is null, or is an array.
      nonStringNonObjectArb.map((v) => JSON.stringify(v)),
      // template missing.
      validBaseArb.map(({ version, files }) => JSON.stringify({ version, files })),
      // version missing.
      validBaseArb.map(({ template, files }) => JSON.stringify({ template, files })),
      // files missing.
      validBaseArb.map(({ template, version }) => JSON.stringify({ template, version })),
      // template not a string.
      fc
        .tuple(validBaseArb, nonStringNonObjectArb)
        .map(([m, bad]) => JSON.stringify({ ...m, template: bad })),
      // version not a string.
      fc
        .tuple(validBaseArb, nonStringNonObjectArb)
        .map(([m, bad]) => JSON.stringify({ ...m, version: bad })),
      // files not an object, or is an array.
      fc
        .tuple(validBaseArb, filesWrongShapeArb)
        .map(([m, bad]) => JSON.stringify({ ...m, files: bad })),
      // files has at least one non-string value.
      fc
        .tuple(
          validBaseArb,
          filesArb,
          genericStringArb,
          fc.oneof(fc.integer(), fc.boolean(), fc.constant(null)),
        )
        .map(([m, extraFiles, badKey, badValue]) =>
          JSON.stringify({ ...m, files: { ...extraFiles, [badKey]: badValue } }),
        ),
      // Not valid JSON at all: a complete valid JSON value followed by
      // trailing garbage, which JSON.parse always rejects.
      validBaseArb.map((m) => `${JSON.stringify(m)}!!not json!!`),
    );

    await fc.assert(
      fc.asyncProperty(malformedArb, async (content) => {
        await withTempDir(async (dir) => {
          await writeFile(join(dir, MANIFEST_FILE), content, "utf8");
          expect(await readManifest(dir)).toBeUndefined();
        });
      }),
      { numRuns: 40, seed: 20260814 },
    );
  });

  // Both of these were raised as SPEC-AMBIGUITY by the generating agent and
  // have since been pinned down in specs/template-provenance.spec.md.

  it("rejects files: null for any template/version", async () => {
    await fc.assert(
      fc.asyncProperty(genericStringArb, genericStringArb, async (template, version) => {
        await withTempDir(async (dir) => {
          await writeFile(
            join(dir, MANIFEST_FILE),
            JSON.stringify({ template, version, files: null }),
            "utf8",
          );
          expect(await readManifest(dir)).toBeUndefined();
        });
      }),
      { numRuns: 20, seed: 20260814 },
    );
  });

  it("strips unrecognized top-level keys, returning exactly the three known fields", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.dictionary(
          fc.string({ minLength: 1 }).filter((k) => !["template", "version", "files"].includes(k)),
          fc.jsonValue(),
        ),
        async (extras) => {
          await withTempDir(async (dir) => {
            const known = { template: "code-local", version: "1.2.3", files: { "a.md": "abc" } };
            await writeFile(
              join(dir, MANIFEST_FILE),
              JSON.stringify({ ...extras, ...known }),
              "utf8",
            );
            const read = await readManifest(dir);
            expect(read).toEqual(known);
            expect(Object.keys(read ?? {}).sort()).toEqual(["files", "template", "version"]);
          });
        },
      ),
      { numRuns: 20, seed: 20260814 },
    );
  });
});

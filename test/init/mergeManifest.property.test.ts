import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TemplateManifest, mergeManifest } from "../../src/init/template.js";

/**
 * Property tests for `mergeManifest`, derived only from the spec:
 *
 *  - carries the given template/version
 *  - existing file baselines preserved, this run's writes layered on top
 *  - optional 5th arg `writtenRegions`: manifest key -> region id -> hash
 *  - region baselines merge PER FILE (recording one file never drops another)
 *  - within a file, written ids override, other ids untouched
 *  - no region baselines anywhere => the `regions` key is omitted entirely
 *  - never mutates `existing`, `written`, or `writtenRegions`
 *  - never drops existing file baselines this run did not write
 *  - four-argument calls behave as before regions existed
 */

const ASSERT = { seed: 42, numRuns: 100 } as const;

// Small pools so keys collide often: overlap is where the merge rules bite.
const fileKey = fc.constantFrom("README.md", "src/a.ts", ".claude/skills/b.md", "ghostrail.toml");
const regionId = fc.constantFrom("header", "body", "footer");
const hash = fc.constantFrom("h0", "h1", "h2", "h3");

const filesArb = fc.dictionary(fileKey, hash);
// Inner maps always carry at least one region: an empty per-file map is not a
// case the spec pins down, so it is kept out of the generators.
const regionsArb = fc.dictionary(fileKey, fc.dictionary(regionId, hash, { minKeys: 1 }));

const nonEmptyRegionsArb = fc.dictionary(fileKey, fc.dictionary(regionId, hash, { minKeys: 1 }), {
  minKeys: 1,
});

const manifestArb = fc.record(
  {
    template: fc.string(),
    version: fc.string(),
    files: filesArb,
    regions: fc.option(regionsArb, { nil: undefined }),
  },
  { requiredKeys: ["template", "version", "files"] },
) as fc.Arbitrary<TemplateManifest>;

const existingArb = fc.option(manifestArb, { nil: undefined });

/** The `files` map the spec describes: existing baselines, writes layered on top. */
function expectedFiles(
  existing: TemplateManifest | undefined,
  written: Record<string, string>,
): Record<string, string> {
  return { ...(existing?.files ?? {}), ...written };
}

/** The per-file region merge the spec describes. */
function expectedRegions(
  existing: TemplateManifest | undefined,
  writtenRegions: Record<string, Record<string, string>> | undefined,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [file, ids] of Object.entries(existing?.regions ?? {})) {
    out[file] = { ...ids };
  }
  for (const [file, ids] of Object.entries(writtenRegions ?? {})) {
    out[file] = { ...(out[file] ?? {}), ...ids };
  }
  return out;
}

function hasRegionsKey(manifest: TemplateManifest): boolean {
  return Object.prototype.hasOwnProperty.call(manifest, "regions");
}

describe("mergeManifest (property)", () => {
  it("always carries the template and version it was given", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          expect(result.template).toBe(template);
          expect(result.version).toBe(version);
        },
      ),
      ASSERT,
    );
  });

  it("layers this run’s writes on top of the existing file baselines", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          expect(result.files).toEqual(expectedFiles(existing, written));
        },
      ),
      ASSERT,
    );
  });

  it("must not drop an existing file baseline this run did not write", () => {
    fc.assert(
      fc.property(
        manifestArb,
        fc.string(),
        fc.string(),
        filesArb,
        (existing, template, version, written) => {
          const result = mergeManifest(existing, template, version, written);
          for (const [file, baseline] of Object.entries(existing.files)) {
            expect(result.files).toHaveProperty([file]);
            if (!Object.prototype.hasOwnProperty.call(written, file)) {
              expect(result.files[file]).toBe(baseline);
            }
          }
        },
      ),
      ASSERT,
    );
  });

  it("merges region baselines per file, written ids winning within a file", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          const expected = expectedRegions(existing, writtenRegions);
          if (Object.keys(expected).length === 0) {
            expect(hasRegionsKey(result)).toBe(false);
          } else {
            expect(result.regions).toEqual(expected);
          }
        },
      ),
      ASSERT,
    );
  });

  it("must not drop the region baselines of files this run recorded nothing for", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        filesArb,
        nonEmptyRegionsArb,
        nonEmptyRegionsArb,
        (template, version, written, existingRegions, writtenRegions) => {
          const existing: TemplateManifest = {
            template: "old-template",
            version: "old-version",
            files: {},
            regions: existingRegions,
          };
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          for (const [file, ids] of Object.entries(existingRegions)) {
            if (!Object.prototype.hasOwnProperty.call(writtenRegions, file)) {
              expect(result.regions?.[file]).toEqual(ids);
            }
          }
        },
      ),
      ASSERT,
    );
  });

  it("overrides only the region ids it wrote, leaving the other ids in that file", () => {
    fc.assert(
      fc.property(
        fileKey,
        fc.dictionary(regionId, hash, { minKeys: 1 }),
        fc.dictionary(regionId, hash, { minKeys: 1 }),
        fc.string(),
        fc.string(),
        (file, existingIds, writtenIds, template, version) => {
          const existing: TemplateManifest = {
            template: "old-template",
            version: "old-version",
            files: {},
            regions: { [file]: existingIds },
          };
          const result = mergeManifest(existing, template, version, {}, { [file]: writtenIds });
          const merged = result.regions?.[file] ?? {};
          for (const [id, h] of Object.entries(writtenIds)) {
            expect(merged[id]).toBe(h);
          }
          for (const [id, h] of Object.entries(existingIds)) {
            if (!Object.prototype.hasOwnProperty.call(writtenIds, id)) {
              expect(merged[id]).toBe(h);
            }
          }
          expect(Object.keys(merged).sort()).toEqual(
            [...new Set([...Object.keys(existingIds), ...Object.keys(writtenIds)])].sort(),
          );
        },
      ),
      ASSERT,
    );
  });

  it("omits the regions key entirely when there are no region baselines at all", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        filesArb,
        filesArb,
        fc.option(fc.constant<Record<string, Record<string, string>>>({}), { nil: undefined }),
        fc.boolean(),
        (template, version, existingFiles, written, writtenRegions, existingHasEmptyRegions) => {
          const existing: TemplateManifest = existingHasEmptyRegions
            ? { template: "old", version: "old", files: existingFiles, regions: {} }
            : { template: "old", version: "old", files: existingFiles };
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          expect(hasRegionsKey(result)).toBe(false);
        },
      ),
      ASSERT,
    );
  });

  it("omits the regions key when there is no existing manifest and nothing written", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), filesArb, (template, version, written) => {
        expect(hasRegionsKey(mergeManifest(undefined, template, version, written))).toBe(false);
        expect(hasRegionsKey(mergeManifest(undefined, template, version, written, {}))).toBe(false);
      }),
      ASSERT,
    );
  });

  it("must not mutate the existing manifest, the written map, or the written regions", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const existingBefore = structuredClone(existing);
          const writtenBefore = structuredClone(written);
          const writtenRegionsBefore = structuredClone(writtenRegions);

          mergeManifest(existing, template, version, written, writtenRegions);

          expect(existing).toEqual(existingBefore);
          expect(written).toEqual(writtenBefore);
          expect(writtenRegions).toEqual(writtenRegionsBefore);
        },
      ),
      ASSERT,
    );
  });

  it("must not let later mutation of the result reach back into the inputs", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        nonEmptyRegionsArb,
        nonEmptyRegionsArb,
        filesArb,
        (template, version, existingRegions, writtenRegions, written) => {
          const existing: TemplateManifest = {
            template: "old",
            version: "old",
            files: { "kept.md": "kept-hash" },
            regions: existingRegions,
          };
          const existingBefore = structuredClone(existing);
          const writtenRegionsBefore = structuredClone(writtenRegions);
          const writtenBefore = structuredClone(written);

          const result = mergeManifest(existing, template, version, written, writtenRegions);

          result.files["kept.md"] = "clobbered";
          for (const ids of Object.values(result.regions ?? {})) {
            for (const id of Object.keys(ids)) ids[id] = "clobbered";
          }

          expect(existing).toEqual(existingBefore);
          expect(writtenRegions).toEqual(writtenRegionsBefore);
          expect(written).toEqual(writtenBefore);
        },
      ),
      ASSERT,
    );
  });

  it("called with four arguments, preserves the regions already on the existing manifest", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        filesArb,
        nonEmptyRegionsArb,
        (template, version, written, existingRegions) => {
          const existing: TemplateManifest = {
            template: "old",
            version: "old",
            files: { "kept.md": "kept-hash" },
            regions: existingRegions,
          };
          const result = mergeManifest(existing, template, version, written);
          expect(result.regions).toEqual(existingRegions);
        },
      ),
      ASSERT,
    );
  });

  it("treats an omitted fifth argument the same as an empty one", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        (existing, template, version, written) => {
          const withoutArg = mergeManifest(existing, template, version, written);
          const withEmpty = mergeManifest(existing, template, version, written, {});
          expect(withEmpty).toEqual(withoutArg);
          expect(hasRegionsKey(withEmpty)).toBe(hasRegionsKey(withoutArg));
        },
      ),
      ASSERT,
    );
  });

  it("is idempotent: re-merging its own result with the same run changes nothing", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const once = mergeManifest(existing, template, version, written, writtenRegions);
          const twice = mergeManifest(once, template, version, written, writtenRegions);
          expect(twice).toEqual(once);
          expect(hasRegionsKey(twice)).toBe(hasRegionsKey(once));
        },
      ),
      ASSERT,
    );
  });

  it("adds no file or region keys beyond the union of its inputs", () => {
    fc.assert(
      fc.property(
        existingArb,
        fc.string(),
        fc.string(),
        filesArb,
        fc.option(regionsArb, { nil: undefined }),
        (existing, template, version, written, writtenRegions) => {
          const result = mergeManifest(existing, template, version, written, writtenRegions);
          const allowedFiles = new Set([
            ...Object.keys(existing?.files ?? {}),
            ...Object.keys(written),
          ]);
          for (const file of Object.keys(result.files)) {
            expect(allowedFiles.has(file)).toBe(true);
          }
          const allowedRegionFiles = new Set([
            ...Object.keys(existing?.regions ?? {}),
            ...Object.keys(writtenRegions ?? {}),
          ]);
          for (const file of Object.keys(result.regions ?? {})) {
            expect(allowedRegionFiles.has(file)).toBe(true);
          }
        },
      ),
      ASSERT,
    );
  });
});

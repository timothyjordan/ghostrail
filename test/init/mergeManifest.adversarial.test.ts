import { describe, expect, it } from "vitest";

import { type TemplateManifest, mergeManifest } from "../../src/init/template.js";

/**
 * Indexed access with strict-mode `undefined` narrowed away. Throws rather than
 * asserting, so a genuinely missing element fails loudly instead of silently
 * comparing against undefined.
 */
function at<T>(items: readonly T[] | Record<string, T>, index: number | string): T {
  const value = (items as Record<string | number, T | undefined>)[index];
  if (value === undefined) throw new Error(`no element at ${String(index)}`);
  return value;
}

/**
 * Adversarial tests for `mergeManifest`, written against the spec only.
 *
 * Spec (verbatim intent):
 * - Returns a manifest carrying the given `template` and `version`, existing file
 *   baselines preserved, and the files this run wrote layered on top.
 * - Optional fifth argument `writtenRegions`: manifest key -> region id -> hash.
 * - Region baselines merge PER FILE.
 * - Within one file, newly written region hashes override same-id hashes and
 *   leave other ids in that file untouched.
 * - With no region baselines at all, the `regions` key is omitted entirely.
 * - Must not mutate `existing`, `written`, or `writtenRegions`.
 * - Must not drop existing file baselines this run did not write.
 * - Must not require the fifth argument.
 */

/** Recursively freeze so any in-place mutation throws under ESM strict mode. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function snapshot<T>(value: T): string {
  return JSON.stringify(value);
}

describe("mergeManifest: template and version retargeting", () => {
  it("carries the given template and version, ignoring what the existing manifest said", () => {
    const existing: TemplateManifest = {
      template: "old-template",
      version: "0.1.0",
      files: { "a.md": "hash-a" },
    };

    const result = mergeManifest(existing, "new-template", "2.3.4", {});

    expect(result.template).toBe("new-template");
    expect(result.version).toBe("2.3.4");
  });

  it("works with no existing manifest at all", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", { "a.md": "hash-a" });

    expect(result.template).toBe("tpl");
    expect(result.version).toBe("1.0.0");
    expect(result.files).toEqual({ "a.md": "hash-a" });
  });

  it("accepts empty-string template and version verbatim", () => {
    const result = mergeManifest(undefined, "", "", {});

    expect(result.template).toBe("");
    expect(result.version).toBe("");
  });
});

describe("mergeManifest: file baselines", () => {
  it("layers written files on top of existing ones and keeps untouched baselines", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: {
        "kept.md": "hash-kept",
        "overwritten.md": "hash-old",
      },
    };

    const result = mergeManifest(existing, "tpl", "1.1.0", {
      "overwritten.md": "hash-new",
      "added.md": "hash-added",
    });

    expect(result.files).toEqual({
      "kept.md": "hash-kept",
      "overwritten.md": "hash-new",
      "added.md": "hash-added",
    });
  });

  it("must not drop existing file baselines when this run wrote nothing", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a", "b.md": "hash-b" },
    };

    const result = mergeManifest(existing, "tpl", "1.0.1", {});

    expect(result.files).toEqual({ "a.md": "hash-a", "b.md": "hash-b" });
  });

  it("returns fresh containers rather than aliasing the caller's objects", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
    };
    const written = { "b.md": "hash-b" };

    const result = mergeManifest(existing, "tpl", "1.0.0", written);

    expect(result).not.toBe(existing);
    expect(result.files).not.toBe(existing.files);
    expect(result.files).not.toBe(written);
  });
});

describe("mergeManifest: the regions key is omitted when there is nothing to record", () => {
  it("omits `regions` entirely when called with four arguments and no existing regions", () => {
    const result = mergeManifest(
      { template: "tpl", version: "1.0.0", files: { "a.md": "hash-a" } },
      "tpl",
      "1.0.0",
      { "b.md": "hash-b" },
    );

    expect("regions" in result).toBe(false);
    expect(result.regions).toBeUndefined();
    expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty("regions");
  });

  it("omits `regions` when there is no existing manifest and no writtenRegions", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", {});

    expect("regions" in result).toBe(false);
  });

  it("omits `regions` when writtenRegions is explicitly undefined", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", { "a.md": "h" }, undefined);

    expect("regions" in result).toBe(false);
  });

  it("must not carry an empty object when writtenRegions is an empty map", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", { "a.md": "h" }, {});

    expect("regions" in result).toBe(false);
  });

  it("must not carry a region entry that holds no baselines", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", { "a.md": "h" }, { "a.md": {} });

    expect(result.regions ?? {}).not.toHaveProperty("a.md");
    expect("regions" in result).toBe(false);
  });

  it("omits `regions` when the existing manifest also omitted it and nothing new was written", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "0.9.0",
      files: { "legacy.md": "hash-legacy" },
    };

    const result = mergeManifest(existing, "tpl", "1.0.0", { "legacy.md": "hash-legacy-2" });

    expect("regions" in result).toBe(false);
  });
});

describe("mergeManifest: the fifth argument is optional", () => {
  it("preserves regions already on the existing manifest when called with four arguments", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: {
        "a.md": { intro: "r-intro", body: "r-body" },
        "b.md": { header: "r-header" },
      },
    };

    const result = mergeManifest(existing, "tpl", "1.1.0", { "a.md": "hash-a2" });

    expect(result.regions).toEqual({
      "a.md": { intro: "r-intro", body: "r-body" },
      "b.md": { header: "r-header" },
    });
  });

  it("behaves identically whether the fifth argument is omitted or passed as undefined", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "r-intro" } },
    };

    const omitted = mergeManifest(existing, "tpl", "1.1.0", { "a.md": "hash-a2" });
    const explicit = mergeManifest(existing, "tpl", "1.1.0", { "a.md": "hash-a2" }, undefined);

    expect(snapshot(explicit)).toBe(snapshot(omitted));
  });
});

describe("mergeManifest: region baselines merge per file", () => {
  it("must not drop the region baselines of files this run did not touch", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a", "b.md": "hash-b" },
      regions: {
        "a.md": { intro: "a-intro-old" },
        "b.md": { intro: "b-intro" },
        "c.md": { intro: "c-intro" },
      },
    };

    const result = mergeManifest(
      existing,
      "tpl",
      "1.1.0",
      { "a.md": "hash-a2" },
      { "a.md": { intro: "a-intro-new" } },
    );

    expect(result.regions).toEqual({
      "a.md": { intro: "a-intro-new" },
      "b.md": { intro: "b-intro" },
      "c.md": { intro: "c-intro" },
    });
  });

  it("adds region baselines for a new file without disturbing existing ones", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "a-intro" } },
    };

    const result = mergeManifest(
      existing,
      "tpl",
      "1.1.0",
      { "new.md": "hash-new" },
      { "new.md": { intro: "new-intro" } },
    );

    expect(result.regions).toEqual({
      "a.md": { intro: "a-intro" },
      "new.md": { intro: "new-intro" },
    });
  });

  it("records regions for several files in one call", () => {
    const result = mergeManifest(
      undefined,
      "tpl",
      "1.0.0",
      { "a.md": "hash-a", "b.md": "hash-b" },
      { "a.md": { intro: "a-intro" }, "b.md": { intro: "b-intro", body: "b-body" } },
    );

    expect(result.regions).toEqual({
      "a.md": { intro: "a-intro" },
      "b.md": { intro: "b-intro", body: "b-body" },
    });
  });
});

describe("mergeManifest: region baselines merge within a file", () => {
  it("overrides same-id hashes and leaves other ids in that file untouched", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: {
        "a.md": { intro: "intro-old", body: "body-old", footer: "footer-old" },
      },
    };

    const result = mergeManifest(
      existing,
      "tpl",
      "1.1.0",
      { "a.md": "hash-a2" },
      { "a.md": { intro: "intro-new", extra: "extra-new" } },
    );

    expect(result.regions).toEqual({
      "a.md": {
        intro: "intro-new",
        body: "body-old",
        footer: "footer-old",
        extra: "extra-new",
      },
    });
  });

  it("keeps every existing id when the written map for that file is empty", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "intro-old", body: "body-old" } },
    };

    const result = mergeManifest(existing, "tpl", "1.1.0", { "a.md": "hash-a2" }, { "a.md": {} });

    expect(result.regions).toEqual({ "a.md": { intro: "intro-old", body: "body-old" } });
  });

  it("records region baselines for a file whose content hash was not written this run", () => {
    const result = mergeManifest(undefined, "tpl", "1.0.0", {}, { "a.md": { intro: "a-intro" } });

    expect(result.regions).toEqual({ "a.md": { intro: "a-intro" } });
  });

  it("treats an empty-string hash as a real recorded baseline, not as absent", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "intro-old" } },
    };

    const result = mergeManifest(existing, "tpl", "1.0.1", {}, { "a.md": { intro: "" } });

    expect(result.regions).toEqual({ "a.md": { intro: "" } });
  });
});

describe("mergeManifest: purity", () => {
  it("must not mutate the existing manifest, the written map, or the writtenRegions map", () => {
    const existing: TemplateManifest = {
      template: "old-tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a", "b.md": "hash-b" },
      regions: { "a.md": { intro: "a-intro" }, "b.md": { intro: "b-intro" } },
    };
    const written = { "a.md": "hash-a2", "c.md": "hash-c" };
    const writtenRegions = {
      "a.md": { intro: "a-intro-2", body: "a-body" },
      "c.md": { intro: "c-intro" },
    };

    const existingBefore = snapshot(existing);
    const writtenBefore = snapshot(written);
    const writtenRegionsBefore = snapshot(writtenRegions);

    mergeManifest(existing, "new-tpl", "2.0.0", written, writtenRegions);

    expect(snapshot(existing)).toBe(existingBefore);
    expect(snapshot(written)).toBe(writtenBefore);
    expect(snapshot(writtenRegions)).toBe(writtenRegionsBefore);
  });

  it("must not write into deeply frozen inputs", () => {
    const existing = deepFreeze<TemplateManifest>({
      template: "old-tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a", "b.md": "hash-b" },
      regions: { "a.md": { intro: "a-intro" }, "b.md": { intro: "b-intro" } },
    });
    const written = deepFreeze({ "a.md": "hash-a2" });
    const writtenRegions = deepFreeze({
      "a.md": { intro: "a-intro-2" },
      "d.md": { intro: "d-intro" },
    });

    const result = mergeManifest(existing, "new-tpl", "2.0.0", written, writtenRegions);

    expect(result.files).toEqual({ "a.md": "hash-a2", "b.md": "hash-b" });
    expect(result.regions).toEqual({
      "a.md": { intro: "a-intro-2" },
      "b.md": { intro: "b-intro" },
      "d.md": { intro: "d-intro" },
    });
  });

  it("returns region containers that are not aliases of the caller's, so later edits do not leak", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "a-intro" } },
    };
    const writtenRegions = { "b.md": { intro: "b-intro" } };

    const result = mergeManifest(existing, "tpl", "1.1.0", {}, writtenRegions);
    const resultBefore = snapshot(result);

    at(writtenRegions, "b.md").intro = "mutated";
    at(existing.regions as Record<string, Record<string, string>>, "a.md").intro = "mutated";

    expect(snapshot(result)).toBe(resultBefore);
    expect(result.regions).not.toBe(existing.regions);
    expect(result.regions?.["a.md"]).not.toBe(existing.regions?.["a.md"]);
    expect(result.regions?.["b.md"]).not.toBe(at(writtenRegions, "b.md"));
  });

  it("is repeatable: the same inputs produce the same manifest twice", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "hash-a" },
      regions: { "a.md": { intro: "a-intro" } },
    };
    const written = { "b.md": "hash-b" };
    const writtenRegions = { "b.md": { intro: "b-intro" } };

    const first = mergeManifest(existing, "tpl", "1.1.0", written, writtenRegions);
    const second = mergeManifest(existing, "tpl", "1.1.0", written, writtenRegions);

    expect(snapshot(second)).toBe(snapshot(first));
  });
});

describe("mergeManifest: hostile keys", () => {
  it("treats a manifest key named like an Object.prototype member as ordinary data", () => {
    const result = mergeManifest(
      undefined,
      "tpl",
      "1.0.0",
      { constructor: "hash-ctor", toString: "hash-tostring" },
      { constructor: { intro: "ctor-intro" } },
    );

    expect(result.files.constructor).toBe("hash-ctor");
    expect(result.files.toString).toBe("hash-tostring");
    expect(result.regions?.constructor).toEqual({ intro: "ctor-intro" });
  });

  it("does not let a `__proto__` region id poison the returned object", () => {
    const result = mergeManifest(
      undefined,
      "tpl",
      "1.0.0",
      { "a.md": "hash-a" },
      { "a.md": { ["__proto__"]: "polluted" } as Record<string, string> },
    );

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it("keeps region ids and file keys distinct even when they collide in name", () => {
    const existing: TemplateManifest = {
      template: "tpl",
      version: "1.0.0",
      files: { "a.md": "file-hash" },
      regions: { "a.md": { "a.md": "region-hash" } },
    };

    const result = mergeManifest(existing, "tpl", "1.0.1", {}, {});

    expect(at(result.files, "a.md")).toBe("file-hash");
    expect(result.regions?.["a.md"]).toEqual({ "a.md": "region-hash" });
  });
});

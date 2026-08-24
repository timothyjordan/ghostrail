import { createHash } from "node:crypto";
/**
 * Adversarial tests for `mergeRegions`, written strictly from
 * `specs/prompt-regions.spec.md` (the spec text shipped with this request) and
 * the unit's public declarations. The implementation was not consulted: every
 * assertion below is what the spec promises, not what any code happens to do.
 */
import { describe, expect, it } from "vitest";
import {
  type ManagedRegion,
  type RegionMerge,
  mergeRegions,
  parseRegions,
  regionHashes,
} from "../../src/init/regions.js";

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

// --- fixture helpers ---------------------------------------------------------

const OPEN = (id: string): string => `<!-- ghostrail:managed id="${id}" -->`;
const CLOSE = "<!-- /ghostrail:managed -->";

/** A managed block whose body (marker-exclusive) is `\n${body}\n`. */
const block = (id: string, body: string): string => `${OPEN(id)}\n${body}\n${CLOSE}`;

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function parseOk(text: string): ManagedRegion[] {
  const parsed = parseRegions(text);
  if (!parsed.ok) {
    throw new Error(`fixture did not parse: ${parsed.error}`);
  }
  return parsed.regions;
}

function hashesOf(text: string): Record<string, string> {
  return regionHashes(parseOk(text));
}

function idsOf(text: string): string[] {
  return parseOk(text).map((region) => region.id);
}

function byId(text: string): Record<string, ManagedRegion> {
  const out: Record<string, ManagedRegion> = {};
  for (const region of parseOk(text)) out[region.id] = region;
  return out;
}

function asMerge(result: RegionMerge | { error: string }): RegionMerge {
  expect(result).not.toHaveProperty("error");
  return result as RegionMerge;
}

const sorted = (values: string[]): string[] => [...values].sort();

/** No id may be reported in more than one outcome list. */
function expectDisjointOutcomes(merge: RegionMerge): void {
  const all = [...merge.updated, ...merge.inserted, ...merge.conflicted, ...merge.unplaceable];
  expect(sorted(all)).toEqual(sorted([...new Set(all)]));
}

/** Nothing separates the two regions but whitespace containing a blank line. */
function expectAdjacentWithBlankLine(text: string, prevId: string, nextId: string): void {
  const map = byId(text);
  const prev = at(map, prevId);
  const next = at(map, nextId);
  expect(prev, `region ${prevId} missing from result`).toBeDefined();
  expect(next, `region ${nextId} missing from result`).toBeDefined();
  expect(prev.end).toBeLessThanOrEqual(next.start);
  const gap = text.slice(prev.end, next.start);
  expect(gap.trim()).toBe("");
  expect(gap).toContain("\n\n");
}

// --- fixtures ----------------------------------------------------------------

const TEMPLATE_ONE = [
  "# Template prompt",
  "",
  "Template prose the repo is free to rewrite.",
  "",
  block("alpha", "Template alpha body."),
  "",
  "Template tail.",
  "",
].join("\n");

const TEMPLATE_ALPHA_HASH = at(hashesOf(TEMPLATE_ONE), "alpha");

// --- already current ---------------------------------------------------------

describe("mergeRegions: a region already equal to the template", () => {
  const current = [
    "# Our own heading",
    "",
    "We rewrote every word of this editable prose.",
    "",
    block("alpha", "Template alpha body."),
    "",
    "Our own tail, heavily edited.",
    "",
  ].join("\n");

  it("writes nothing, reports the id nowhere, but still records its hash", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, {}));

    expect(merge.text).toBe(current);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).toHaveProperty("alpha");
    expect(merge.hashes.alpha).toBe(TEMPLATE_ALPHA_HASH);
    expectDisjointOutcomes(merge);
  });

  it("is decided on the body alone, so differing editable text is irrelevant", () => {
    const wildlyDifferentEditable = [
      "completely different opening",
      "",
      block("alpha", "Template alpha body."),
      "no blank line here at all",
    ].join("\n");

    const merge = asMerge(mergeRegions(wildlyDifferentEditable, TEMPLATE_ONE, {}));

    expect(merge.text).toBe(wildlyDifferentEditable);
    expect(merge.conflicted).toEqual([]);
    expect(merge.updated).toEqual([]);
    expect(merge.hashes.alpha).toBe(TEMPLATE_ALPHA_HASH);
  });

  it("records its hash even when `recorded` is undefined", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, undefined));

    expect(merge.text).toBe(current);
    expect(merge.hashes.alpha).toBe(TEMPLATE_ALPHA_HASH);
    expect(merge.conflicted).toEqual([]);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
  });
});

// --- update ------------------------------------------------------------------

describe("mergeRegions: a region whose body matches the recorded baseline", () => {
  const current = [
    "# Our prompt",
    "",
    "Our editable prose.",
    "",
    block("alpha", "Old alpha body."),
    "",
    "Our editable tail.",
    "",
  ].join("\n");

  const recorded = { alpha: at(hashesOf(current), "alpha") };

  it("replaces only the body and leaves every editable byte verbatim", () => {
    const expected = [
      "# Our prompt",
      "",
      "Our editable prose.",
      "",
      block("alpha", "Template alpha body."),
      "",
      "Our editable tail.",
      "",
    ].join("\n");

    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, recorded));

    expect(merge.text).toBe(expected);
    expect(merge.updated).toEqual(["alpha"]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expectDisjointOutcomes(merge);
  });

  it("records the TEMPLATE body hash, not the old repo body hash", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, recorded));

    expect(merge.hashes.alpha).toBe(TEMPLATE_ALPHA_HASH);
    expect(merge.hashes.alpha).not.toBe(recorded.alpha);
  });

  it("re-parses to the template id and the template body exactly", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, recorded));

    expect(idsOf(merge.text)).toEqual(["alpha"]);
    expect(at(byId(merge.text), "alpha").body).toBe(at(byId(TEMPLATE_ONE), "alpha").body);
  });
});

// --- conflict ----------------------------------------------------------------

describe("mergeRegions: a region the repo edited", () => {
  const current = [
    "# Our prompt",
    "",
    block("alpha", "A sentence we reworded ourselves."),
    "",
  ].join("\n");

  it("is conflicted and untouched when the recorded baseline is stale", () => {
    const stale = { alpha: sha256("a body this file never had") };

    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, stale));

    expect(merge.text).toBe(current);
    expect(merge.conflicted).toEqual(["alpha"]);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expectDisjointOutcomes(merge);
  });

  it("is conflicted when nothing at all is recorded for that id", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, {}));

    expect(merge.text).toBe(current);
    expect(merge.conflicted).toEqual(["alpha"]);
    expect(merge.updated).toEqual([]);
  });

  it("must NOT be recorded in `hashes`", () => {
    const stale = { alpha: sha256("nope") };

    const withStale = asMerge(mergeRegions(current, TEMPLATE_ONE, stale));
    const withNothing = asMerge(mergeRegions(current, TEMPLATE_ONE, {}));

    expect(withStale.hashes).not.toHaveProperty("alpha");
    expect(withNothing.hashes).not.toHaveProperty("alpha");
  });

  it("writes nothing at all when every template region is conflicted", () => {
    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, {}));

    expect(merge.text).toBe(current);
  });
});

// --- no manifest at all ------------------------------------------------------

describe("mergeRegions: `recorded` is undefined", () => {
  const template = [
    "# Template",
    "",
    block("alpha", "Template alpha body."),
    "",
    "between",
    "",
    block("beta", "Template beta body."),
    "",
    "between two",
    "",
    block("gamma", "Template gamma body."),
    "",
  ].join("\n");

  const current = [
    "# Ours",
    "",
    block("alpha", "Template alpha body."),
    "",
    "our prose",
    "",
    block("beta", "We changed this one."),
    "",
  ].join("\n");

  it("writes nothing: `text` is strictly equal to `current`", () => {
    const merge = asMerge(mergeRegions(current, template, undefined));

    expect(merge.text).toBe(current);
  });

  it("conflicts every region that is not already byte-identical, and inserts nothing", () => {
    const merge = asMerge(mergeRegions(current, template, undefined));

    expect(sorted(merge.conflicted)).toEqual(["beta", "gamma"]);
    expect(merge.inserted).toEqual([]);
    expect(merge.updated).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expectDisjointOutcomes(merge);
  });

  it("conflicts a region the repo lacks entirely rather than inserting it", () => {
    const merge = asMerge(mergeRegions(current, template, undefined));

    expect(merge.conflicted).toContain("gamma");
    expect(merge.inserted).not.toContain("gamma");
    expect(merge.unplaceable).not.toContain("gamma");
    expect(idsOf(merge.text)).toEqual(["alpha", "beta"]);
  });

  it("still hashes the already-matching region, and only that one", () => {
    const merge = asMerge(mergeRegions(current, template, undefined));

    expect(merge.hashes).toEqual({ alpha: at(hashesOf(template), "alpha") });
  });

  it("hashes every region when the file is byte-identical to the template", () => {
    const merge = asMerge(mergeRegions(template, template, undefined));

    expect(merge.text).toBe(template);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).toEqual(hashesOf(template));
  });
});

// --- placement ---------------------------------------------------------------

describe("mergeRegions: placing a region the repo lacks", () => {
  const template = [
    "# Template",
    "",
    block("a", "body a"),
    "",
    "template prose 1",
    "",
    block("b", "body b"),
    "",
    "template prose 2",
    "",
    block("c", "body c"),
    "",
    "template prose 3",
    "",
    block("d", "body d"),
    "",
  ].join("\n");

  it("inserts after the nearest preceding region the repo shares with the template", () => {
    const current = [
      "# Ours",
      "",
      "completely rewritten intro",
      "",
      block("a", "body a"),
      "",
      "our own middle prose",
      "",
      block("c", "body c"),
      "",
      "our own tail prose",
      "",
    ].join("\n");
    const recorded = hashesOf(current);

    const merge = asMerge(mergeRegions(current, template, recorded));

    expect(sorted(merge.inserted)).toEqual(["b", "d"]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.updated).toEqual([]);
    expect(idsOf(merge.text)).toEqual(["a", "b", "c", "d"]);
    expectAdjacentWithBlankLine(merge.text, "a", "b");
    expectAdjacentWithBlankLine(merge.text, "c", "d");
    expectDisjointOutcomes(merge);
  });

  it("keeps the surrounding editable text exactly as the repo wrote it", () => {
    const current = [
      "# Ours",
      "",
      "completely rewritten intro",
      "",
      block("a", "body a"),
      "",
      "our own middle prose",
      "",
      block("c", "body c"),
      "",
      "our own tail prose",
      "",
    ].join("\n");

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));

    expect(merge.text.startsWith("# Ours\n\ncompletely rewritten intro\n\n")).toBe(true);
    expect(merge.text).toContain("our own middle prose");
    expect(merge.text).toContain("our own tail prose");
    expect(merge.text).not.toContain("template prose 1");
    expect(merge.text).not.toContain("template prose 2");
  });

  it("re-parses the inserted region with the template id and the template body", () => {
    const current = ["# Ours", "", block("a", "body a"), "", "tail", ""].join("\n");

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));
    const result = byId(merge.text);
    const source = byId(template);

    for (const id of ["b", "c", "d"]) {
      expect(merge.inserted).toContain(id);
      expect(at(result, id).body).toBe(at(source, id).body);
    }
  });

  it("records hashes for the regions it inserted", () => {
    const current = ["# Ours", "", block("a", "body a"), ""].join("\n");

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));

    expect(merge.hashes).toEqual(hashesOf(template));
  });

  it("inserts before the nearest following region when nothing precedes it", () => {
    const twoRegionTemplate = [
      "# Template",
      "",
      block("a", "body a"),
      "",
      "template middle",
      "",
      block("b", "body b"),
      "",
    ].join("\n");
    const current = ["# Ours", "", "our intro", "", block("b", "body b"), "", "our tail", ""].join(
      "\n",
    );

    const merge = asMerge(mergeRegions(current, twoRegionTemplate, hashesOf(current)));

    expect(merge.inserted).toEqual(["a"]);
    expect(idsOf(merge.text)).toEqual(["a", "b"]);
    expectAdjacentWithBlankLine(merge.text, "a", "b");
    expect(merge.text).toContain("our intro");
    expect(merge.text).toContain("our tail");
  });

  it("is unplaceable when the repo has regions but shares none with the template", () => {
    const current = [
      "# Ours",
      "",
      block("zeta", "a region the template does not mention"),
      "",
    ].join("\n");

    const merge = asMerge(mergeRegions(current, TEMPLATE_ONE, hashesOf(current)));

    expect(merge.unplaceable).toEqual(["alpha"]);
    expect(merge.inserted).toEqual([]);
    expect(merge.updated).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.text).toBe(current);
    expect(merge.hashes).not.toHaveProperty("alpha");
    expectDisjointOutcomes(merge);
  });

  it("treats a file with NO regions as the migration case, not a finding", () => {
    const current = "# A prompt scaffolded before regions existed.\n\nJust prose.\n";

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));

    expect(merge.text).toBe(current);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).toEqual({});
  });

  it("treats an empty file as the migration case too", () => {
    const merge = asMerge(mergeRegions("", template, {}));

    expect(merge.text).toBe("");
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).toEqual({});
  });
});

// --- must nots ---------------------------------------------------------------

describe("mergeRegions: must nots", () => {
  it("leaves a region the template does not mention exactly as it is, in place", () => {
    const template = ["# Template", "", block("alpha", "Template alpha body."), ""].join("\n");
    const current = [
      "# Ours",
      "",
      block("ours-only", "Something we own outright."),
      "",
      "our prose",
      "",
      block("alpha", "Stale alpha body."),
      "",
      block("ours-only-2", "Another of ours."),
      "",
    ].join("\n");
    const recorded = { alpha: at(hashesOf(current), "alpha") };

    const merge = asMerge(mergeRegions(current, template, recorded));

    expect(idsOf(merge.text)).toEqual(["ours-only", "alpha", "ours-only-2"]);
    const result = byId(merge.text);
    const before = byId(current);
    expect(at(result, "ours-only").body).toBe(at(before, "ours-only").body);
    expect(at(result, "ours-only-2").body).toBe(at(before, "ours-only-2").body);
    expect(merge.updated).toEqual(["alpha"]);
    expect(merge.hashes).not.toHaveProperty("ours-only");
    expect(merge.hashes).not.toHaveProperty("ours-only-2");
  });

  it("never reports an id in more than one outcome list", () => {
    const template = [
      "# Template",
      "",
      block("intro", "Template intro body."),
      "",
      "prose",
      "",
      block("rules", "Template rules body."),
      "",
      "prose",
      "",
      block("output", "Template output body."),
      "",
    ].join("\n");
    const current = [
      "# Ours",
      "",
      block("intro", "Template intro body."),
      "",
      "our prose",
      "",
      block("rules", "Rules we reworded ourselves."),
      "",
      "our tail",
      "",
    ].join("\n");
    const recorded = {
      intro: at(hashesOf(template), "intro"),
      rules: sha256("a baseline this file no longer matches"),
    };

    const merge = asMerge(mergeRegions(current, template, recorded));

    expectDisjointOutcomes(merge);
    expect(merge.conflicted).toEqual(["rules"]);
    expect(merge.inserted).toEqual(["output"]);
    expect(merge.updated).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).not.toHaveProperty("rules");
    expect(merge.hashes.intro).toBe(at(hashesOf(template), "intro"));
    expect(merge.hashes.output).toBe(at(hashesOf(template), "output"));
    expect(idsOf(merge.text)).toEqual(["intro", "rules", "output"]);
    expect(at(byId(merge.text), "rules").body).toBe(at(byId(current), "rules").body);
    expectAdjacentWithBlankLine(merge.text, "rules", "output");
  });

  it("never records a hash for an id the template does not have", () => {
    const template = ["# Template", "", block("alpha", "Template alpha body."), ""].join("\n");
    const current = [
      "# Ours",
      "",
      block("alpha", "Template alpha body."),
      "",
      block("extra", "ours"),
      "",
    ].join("\n");

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));

    expect(Object.keys(merge.hashes).sort()).toEqual(["alpha"]);
  });

  it("does not mutate `recorded`", () => {
    const template = ["# Template", "", block("alpha", "Template alpha body."), ""].join("\n");
    const current = ["# Ours", "", block("alpha", "Old alpha body."), ""].join("\n");
    const recorded = { alpha: at(hashesOf(current), "alpha"), orphan: sha256("x") };
    const snapshot = structuredClone(recorded);

    const merge = asMerge(mergeRegions(current, template, recorded));

    expect(recorded).toEqual(snapshot);
    expect(merge.hashes).not.toBe(recorded);
  });

  it("does not throw on malformed input, and returns `{ error }` instead", () => {
    const unclosed = ["# Doc", "", OPEN("alpha"), "body with no closing marker", ""].join("\n");
    const strayClose = ["# Doc", "", CLOSE, "a close with no open", ""].join("\n");
    const wellFormed = ["# Doc", "", block("alpha", "Template alpha body."), ""].join("\n");

    for (const bad of [unclosed, strayClose]) {
      expect(() => mergeRegions(bad, wellFormed, {})).not.toThrow();
      expect(() => mergeRegions(wellFormed, bad, {})).not.toThrow();

      const fromCurrent = mergeRegions(bad, wellFormed, {});
      expect(fromCurrent).toHaveProperty("error");
      expect(typeof (fromCurrent as { error: string }).error).toBe("string");

      const fromTemplate = mergeRegions(wellFormed, bad, {});
      expect(fromTemplate).toHaveProperty("error");
      expect(typeof (fromTemplate as { error: string }).error).toBe("string");
    }
  });

  it("reports malformed text as a parse error rather than a partial parse", () => {
    const unclosed = ["# Doc", "", OPEN("alpha"), "body with no closing marker", ""].join("\n");
    const strayClose = ["# Doc", "", CLOSE, ""].join("\n");

    expect(parseRegions(unclosed).ok).toBe(false);
    expect(parseRegions(strayClose).ok).toBe(false);
  });
});

// --- boundaries --------------------------------------------------------------

describe("mergeRegions: boundaries", () => {
  it("does nothing when the template has no managed regions", () => {
    const current = ["# Ours", "", block("ours", "ours"), "", "tail", ""].join("\n");
    const template = "# Template\n\nNo managed regions here.\n";

    const merge = asMerge(mergeRegions(current, template, hashesOf(current)));

    expect(merge.text).toBe(current);
    expect(merge.updated).toEqual([]);
    expect(merge.inserted).toEqual([]);
    expect(merge.conflicted).toEqual([]);
    expect(merge.unplaceable).toEqual([]);
    expect(merge.hashes).toEqual({});
  });

  it("handles a template region with an empty body", () => {
    const template = ["# Template", "", block("empty", ""), ""].join("\n");
    const current = ["# Ours", "", block("empty", "used to say something"), ""].join("\n");
    const recorded = { empty: at(hashesOf(current), "empty") };

    const merge = asMerge(mergeRegions(current, template, recorded));

    expect(merge.updated).toEqual(["empty"]);
    expect(merge.text).toBe(["# Ours", "", block("empty", ""), ""].join("\n"));
    expect(at(byId(merge.text), "empty").body).toBe(at(byId(template), "empty").body);
    expect(merge.hashes.empty).toBe(at(hashesOf(template), "empty"));
  });

  it("matches by id, not by position", () => {
    const template = [
      "# Template",
      "",
      block("one", "Template one body."),
      "",
      block("two", "Template two body."),
      "",
    ].join("\n");
    const current = [
      "# Ours",
      "",
      block("two", "Old two body."),
      "",
      "our prose",
      "",
      block("one", "Old one body."),
      "",
    ].join("\n");
    const recorded = hashesOf(current);

    const merge = asMerge(mergeRegions(current, template, recorded));

    expect(sorted(merge.updated)).toEqual(["one", "two"]);
    expect(idsOf(merge.text)).toEqual(["two", "one"]);
    const result = byId(merge.text);
    const source = byId(template);
    expect(at(result, "one").body).toBe(at(source, "one").body);
    expect(at(result, "two").body).toBe(at(source, "two").body);
    expect(merge.text).toContain("our prose");
  });

  it("hashes the body only, as sha256 hex", () => {
    const text = ["# Doc", "", block("alpha", "Template alpha body."), ""].join("\n");

    const hashes = regionHashes(parseOk(text));

    expect(hashes.alpha).toBe(sha256("\nTemplate alpha body.\n"));
  });
});

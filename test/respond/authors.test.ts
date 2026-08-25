import { describe, expect, it } from "vitest";
import {
  BUILT_IN_IGNORED_AUTHORS,
  parseAuthorList,
  resolveIgnoredAuthors,
} from "../../src/respond/authors.js";

/**
 * Oracle: specs/respond-comment-filtering.spec.md (TJ-1667), written from the
 * issue before the implementation.
 */
describe("parseAuthorList", () => {
  it("splits on commas and trims", () => {
    expect(parseAuthorList("linear, dependabot ,codecov")).toEqual([
      "linear",
      "dependabot",
      "codecov",
    ]);
  });

  it("drops empty entries rather than yielding a login that matches nothing", () => {
    expect(parseAuthorList("linear,,  ,dependabot")).toEqual(["linear", "dependabot"]);
  });

  it("treats an undefined or blank value as an empty list", () => {
    expect(parseAuthorList(undefined)).toEqual([]);
    expect(parseAuthorList("")).toEqual([]);
    expect(parseAuthorList("   ")).toEqual([]);
  });
});

describe("resolveIgnoredAuthors", () => {
  it("ignores the Linear bot for a linear source with nothing configured", () => {
    expect(resolveIgnoredAuthors({ sourceKind: "linear" })).toEqual(["linear"]);
  });

  it("contributes no built-in for a source kind that has none", () => {
    expect(BUILT_IN_IGNORED_AUTHORS["github-issues"]).toBeUndefined();
    expect(resolveIgnoredAuthors({ sourceKind: "github-issues" })).toEqual([]);
  });

  it("returns an empty list when nothing is configured and no source kind is known", () => {
    expect(resolveIgnoredAuthors({})).toEqual([]);
  });

  it("unions built-ins, config, and env, in that order", () => {
    expect(
      resolveIgnoredAuthors({
        sourceKind: "linear",
        configured: ["codecov"],
        env: "dependabot",
      }),
    ).toEqual(["linear", "codecov", "dependabot"]);
  });

  it("keeps the env variable working on its own, as existing setups have it", () => {
    expect(resolveIgnoredAuthors({ env: "linear,dependabot" })).toEqual(["linear", "dependabot"]);
  });

  it("lowercases every entry so the dedupe agrees with the case-insensitive match", () => {
    expect(resolveIgnoredAuthors({ configured: ["Linear", "DependaBot[bot]"] })).toEqual([
      "linear",
      "dependabot[bot]",
    ]);
  });

  it("collapses a duplicate that differs only in case or whitespace", () => {
    expect(
      resolveIgnoredAuthors({ sourceKind: "linear", configured: [" LINEAR "], env: "linear" }),
    ).toEqual(["linear"]);
  });

  it("cannot be made to un-ignore a built-in default", () => {
    // Union, not override: config and env only ever add (spec, "Where the list
    // comes from"). A linear source ignores `linear` whatever else is set.
    expect(resolveIgnoredAuthors({ sourceKind: "linear", configured: [] })).toContain("linear");
    expect(resolveIgnoredAuthors({ sourceKind: "linear", configured: ["codecov"] })).toContain(
      "linear",
    );
  });

  it("drops blanks contributed by any source", () => {
    expect(resolveIgnoredAuthors({ configured: ["   ", "codecov"], env: " , " })).toEqual([
      "codecov",
    ]);
  });
});

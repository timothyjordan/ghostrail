import { describe, expect, it } from "vitest";

import { branchName, slugify } from "../../src/loop/branch.js";

/**
 * Tests written from the spec for `branchName` only. The oracle is the stated
 * contract:
 *   - `<prefix>/<id>-<slug(title)>`, id lowercased
 *   - title that slugs to nothing -> `<prefix>/<id>`, no trailing hyphen
 *   - a cycle tag is appended to the end, separated by a hyphen
 *   - no cycle / `undefined` cycle / empty-string cycle are all "no cycle"
 *   - distinct cycles -> distinct branches; equal cycles -> equal branches
 *   - never ends with a hyphen; never drops or alters prefix, id, or slug
 */

const PREFIX = "ghostrail";
const ID = "TJ-1689";
const TITLE = "Recurring item collides with an open PR";

describe("branchName: base shape", () => {
  it("returns <prefix>/<id>-<slug(title)> with the id lowercased", () => {
    expect(branchName("ghostrail", "TJ-1689", "Add search")).toBe("ghostrail/tj-1689-add-search");
  });

  it("lowercases an all-uppercase id", () => {
    expect(branchName("feat", "ABC-42", "Ship it")).toBe("feat/abc-42-ship-it");
  });

  it("leaves an already-lowercase id alone", () => {
    expect(branchName("feat", "abc-42", "Ship it")).toBe("feat/abc-42-ship-it");
  });

  it("lowercases a mixed-case id", () => {
    expect(branchName("feat", "Tj-1689", "Ship it")).toBe("feat/tj-1689-ship-it");
  });

  it("keeps the prefix exactly as given, including its case", () => {
    expect(branchName("Feature", "TJ-1", "Ship it").startsWith("Feature/")).toBe(true);
  });

  it("uses slug(title) for the title segment", () => {
    const title = "  Fix   the (broken) OAuth callback!!  ";
    expect(branchName(PREFIX, ID, title)).toBe(`${PREFIX}/${ID.toLowerCase()}-${slugify(title)}`);
  });

  it("is deterministic across repeated calls with the same arguments", () => {
    const a = branchName(PREFIX, ID, TITLE);
    const b = branchName(PREFIX, ID, TITLE);
    const c = branchName(PREFIX, ID, TITLE);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });
});

describe("branchName: titles that slug to nothing", () => {
  const emptyish = ["", "   ", "!!!", "---", "...", "?!", "/", "___", "@#$%^&*"];

  it.each(emptyish)("returns <prefix>/<id> with no trailing hyphen for %j", (title) => {
    expect(branchName(PREFIX, "TJ-7", title)).toBe(`${PREFIX}/tj-7`);
  });

  it.each(emptyish)("never ends with a hyphen for %j", (title) => {
    expect(branchName(PREFIX, "TJ-7", title).endsWith("-")).toBe(false);
  });

  it("appends the cycle directly after the id when the title is empty", () => {
    const name = branchName(PREFIX, "TJ-7", "", "w03");
    expect(name).toBe(`${PREFIX}/tj-7-w03`);
    expect(name).not.toContain("--");
  });
});

describe("branchName: no cycle is the pre-existing behavior", () => {
  it("omitting the argument and passing undefined give the same result", () => {
    expect(branchName(PREFIX, ID, TITLE, undefined)).toBe(branchName(PREFIX, ID, TITLE));
  });

  it("treats an empty-string cycle as no cycle at all", () => {
    expect(branchName(PREFIX, ID, TITLE, "")).toBe(branchName(PREFIX, ID, TITLE));
  });

  it("treats an empty-string cycle as no cycle for an empty title too", () => {
    expect(branchName(PREFIX, "TJ-7", "", "")).toBe(`${PREFIX}/tj-7`);
  });

  it("does not end with a hyphen when the cycle is an empty string", () => {
    expect(branchName(PREFIX, ID, TITLE, "").endsWith("-")).toBe(false);
    expect(branchName(PREFIX, "TJ-7", "!!!", "").endsWith("-")).toBe(false);
  });
});

describe("branchName: cycle tagging", () => {
  it("appends the cycle to the end, separated by a hyphen", () => {
    const base = branchName(PREFIX, ID, TITLE);
    expect(branchName(PREFIX, ID, TITLE, "2026-w03")).toBe(`${base}-2026-w03`);
  });

  it("does not drop or alter the prefix, id, or title slug when a cycle is supplied", () => {
    const base = branchName(PREFIX, ID, TITLE);
    const tagged = branchName(PREFIX, ID, TITLE, "cycle7");
    expect(tagged.startsWith(base)).toBe(true);
    expect(tagged.startsWith(`${PREFIX}/`)).toBe(true);
    expect(tagged).toContain(ID.toLowerCase());
    expect(tagged).toContain(slugify(TITLE));
  });

  it("still lowercases the id when a cycle is supplied", () => {
    expect(branchName("feat", "ABC-42", "Ship it", "w1")).toBe("feat/abc-42-ship-it-w1");
  });

  it("gives two different cycles two different branch names", () => {
    expect(branchName(PREFIX, ID, TITLE, "2026-w03")).not.toBe(
      branchName(PREFIX, ID, TITLE, "2026-w04"),
    );
  });

  it("keeps every cycle in a run of cycles distinct", () => {
    const cycles = [
      "2026-w01",
      "2026-w02",
      "2026-w03",
      "2026-01-01",
      "2026-01-02",
      "daily",
      "weekly",
      "1",
      "2",
      "10",
    ];
    const names = cycles.map((cycle) => branchName(PREFIX, ID, TITLE, cycle));
    expect(new Set(names).size).toBe(cycles.length);
  });

  it("distinguishes a cycle from no cycle", () => {
    expect(branchName(PREFIX, ID, TITLE, "2026-w03")).not.toBe(branchName(PREFIX, ID, TITLE));
  });

  it("gives the same cycle the same branch name, so retries share one branch", () => {
    const first = branchName(PREFIX, ID, TITLE, "2026-w03");
    const retry = branchName(PREFIX, ID, TITLE, "2026-w03");
    const thirdAttempt = branchName(PREFIX, ID, TITLE, "2026-w03");
    expect(retry).toBe(first);
    expect(thirdAttempt).toBe(first);
  });

  it("distinguishes cycles that differ only in a single character", () => {
    expect(branchName(PREFIX, ID, TITLE, "w3")).not.toBe(branchName(PREFIX, ID, TITLE, "w4"));
  });

  it("distinguishes cycles that differ only by a trailing digit", () => {
    expect(branchName(PREFIX, ID, TITLE, "w1")).not.toBe(branchName(PREFIX, ID, TITLE, "w10"));
  });
});

describe("branchName: must-not rules", () => {
  const cases: Array<[string, string, string, string | undefined]> = [
    [PREFIX, ID, TITLE, undefined],
    [PREFIX, ID, TITLE, ""],
    [PREFIX, ID, TITLE, "2026-w03"],
    [PREFIX, "TJ-7", "", undefined],
    [PREFIX, "TJ-7", "", "w03"],
    [PREFIX, "TJ-7", "!!!", "w03"],
    [PREFIX, "TJ-7", "trailing punctuation!!!", "w03"],
    [PREFIX, "TJ-7", "hyphen-ending-title-", "w03"],
    [PREFIX, "TJ-7", TITLE, "-"],
    [PREFIX, "TJ-7", TITLE, "w03-"],
    [PREFIX, "TJ-7", "", "-"],
  ];

  it.each(cases)("never ends with a hyphen (%s, %s, %j, %j)", (prefix, id, title, cycle) => {
    expect(branchName(prefix, id, title, cycle).endsWith("-")).toBe(false);
  });

  it("does not lose the title slug for a long title when a cycle is supplied", () => {
    const longTitle =
      "A very long recurring work item title that will almost certainly be truncated by the slug rules";
    const base = branchName(PREFIX, ID, longTitle);
    const tagged = branchName(PREFIX, ID, longTitle, "2026-w03");
    expect(tagged).toBe(`${base}-2026-w03`);
  });

  it("does not alter the id when the id contains uppercase and a cycle is supplied", () => {
    const tagged = branchName(PREFIX, "TJ-1689", TITLE, "2026-w03");
    expect(tagged.startsWith(`${PREFIX}/tj-1689-`)).toBe(true);
  });
});

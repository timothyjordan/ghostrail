import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../src/loop/index.js";
import {
  GHOSTRAIL_MARKER,
  commitMessage,
  ghOpenPrArgs,
  parseCommentList,
  parseOpenPrList,
  parsePrUrl,
  prBody,
} from "../../src/publish/index.js";

describe("GHOSTRAIL_MARKER", () => {
  it("is the ghostrail HTML comment marker", () => {
    expect(GHOSTRAIL_MARKER).toBe("<!-- ghostrail -->");
  });
});

describe("parsePrUrl", () => {
  it("parses a bare pull URL", () => {
    expect(parsePrUrl("https://github.com/o/r/pull/42\n")).toEqual({
      number: 42,
      url: "https://github.com/o/r/pull/42",
    });
  });

  it("parses a URL embedded in surrounding text", () => {
    expect(parsePrUrl("Created: https://github.com/o/r/pull/7 done")).toEqual({
      number: 7,
      url: "https://github.com/o/r/pull/7",
    });
  });

  it("returns the number as a number type", () => {
    const result = parsePrUrl("https://github.com/o/r/pull/7 done");
    expect(typeof result.number).toBe("number");
    expect(result.number).toBe(7);
  });

  it("matches http as well as https", () => {
    expect(parsePrUrl("http://example.com/o/r/pull/13")).toEqual({
      number: 13,
      url: "http://example.com/o/r/pull/13",
    });
  });

  it("returns the first URL when several are present", () => {
    expect(parsePrUrl("https://github.com/o/r/pull/1 and https://github.com/o/r/pull/2")).toEqual({
      number: 1,
      url: "https://github.com/o/r/pull/1",
    });
  });

  it("throws when no pull URL is present", () => {
    expect(() => parsePrUrl("no url here")).toThrow();
  });

  it("throws on an empty string", () => {
    expect(() => parsePrUrl("")).toThrow();
  });
});

describe("commitMessage", () => {
  it("defaults the type to fix", () => {
    expect(commitMessage("TJ-1", "Fix bug")).toBe("fix: Fix bug (TJ-1)");
  });

  it("uses the provided type", () => {
    expect(commitMessage("TJ-1", "X", "chore")).toBe("chore: X (TJ-1)");
  });
});

describe("prBody", () => {
  const summary = "This is a summary.";

  it("leads with the What changed heading, then the trimmed summary", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, summary);
    expect(result.startsWith("## What changed")).toBe(true);
    expect(result).toContain(`## What changed\n\n${summary.trim()}`);
  });

  it("trims surrounding whitespace off the summary", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, "   \n  This is a summary.  \n ");
    expect(result).toContain("## What changed\n\nThis is a summary.\n");
  });

  it("includes the factory run line for the item id", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, summary);
    expect(result.includes("Factory run for TJ-9.")).toBe(true);
  });

  it("ends with the ghostrail marker", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, summary);
    expect(result.includes(GHOSTRAIL_MARKER)).toBe(true);
    expect(result.endsWith(GHOSTRAIL_MARKER)).toBe(true);
  });

  it("includes the url when it is a non-empty string", () => {
    const url = "https://linear.app/team/issue/TJ-9";
    const item: WorkItem = { id: "TJ-9", title: "Some title", url };
    const result = prBody(item, summary);
    expect(result.includes(url)).toBe(true);
  });

  it("omits the url when it is absent", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, summary);
    expect(result.includes("http")).toBe(false);
  });

  it("omits the url when it is an empty string", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title", url: "" };
    const result = prBody(item, summary);
    // an empty url should never appear as its own line of content
    expect(result.includes(GHOSTRAIL_MARKER)).toBe(true);
    expect(result).toContain("Factory run for TJ-9.\n\n");
  });

  it("adds the How to test section only when a test plan is given", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const withPlan = prBody(item, summary, "run `pnpm benchmark --classify`");
    expect(withPlan).toContain("## How to test\n\nrun `pnpm benchmark --classify`");
    // Order: what changed, then how to test, then the footer.
    expect(withPlan.indexOf("## What changed")).toBeLessThan(withPlan.indexOf("## How to test"));
    expect(withPlan.indexOf("## How to test")).toBeLessThan(withPlan.indexOf("Factory run for"));

    for (const blank of [undefined, "", "   \n\t "]) {
      expect(prBody(item, summary, blank)).not.toContain("## How to test");
    }
  });

  it("separates the factory footer from the agent's prose with a rule", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const result = prBody(item, summary);
    expect(result).toContain("\n---\n\nFactory run for TJ-9.");
  });

  it("passes the summary through byte for byte apart from trimming", () => {
    const item: WorkItem = { id: "TJ-9", title: "Some title" };
    const markdown = "Did a thing.\n\n- one\n- two\n\n```ts\nconst x = 1;\n```";
    expect(prBody(item, markdown)).toContain(markdown);
  });
});

describe("ghOpenPrArgs", () => {
  it("builds args with a single label", () => {
    expect(
      ghOpenPrArgs({
        baseBranch: "main",
        headBranch: "fix/x",
        title: "t",
        body: "b",
        labels: ["ghostrail"],
      }),
    ).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "fix/x",
      "--title",
      "t",
      "--body",
      "b",
      "--label",
      "ghostrail",
    ]);
  });

  it("emits a --label pair per label in order", () => {
    expect(
      ghOpenPrArgs({
        baseBranch: "main",
        headBranch: "fix/x",
        title: "t",
        body: "b",
        labels: ["ghostrail", "bug"],
      }),
    ).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "fix/x",
      "--title",
      "t",
      "--body",
      "b",
      "--label",
      "ghostrail",
      "--label",
      "bug",
    ]);
  });

  it("emits no --label when labels is empty", () => {
    expect(
      ghOpenPrArgs({
        baseBranch: "main",
        headBranch: "fix/x",
        title: "t",
        body: "b",
        labels: [],
      }),
    ).toEqual(["pr", "create", "--base", "main", "--head", "fix/x", "--title", "t", "--body", "b"]);
  });
});

describe("parseOpenPrList", () => {
  it("maps a valid two-element array preserving order", () => {
    const stdout = JSON.stringify([
      { number: 1, url: "https://github.com/o/r/pull/1", headRefName: "fix/a" },
      { number: 2, url: "https://github.com/o/r/pull/2", headRefName: "fix/b" },
    ]);
    expect(parseOpenPrList(stdout)).toEqual([
      { number: 1, url: "https://github.com/o/r/pull/1", headBranch: "fix/a" },
      { number: 2, url: "https://github.com/o/r/pull/2", headBranch: "fix/b" },
    ]);
  });

  it("skips an element missing headRefName", () => {
    const stdout = JSON.stringify([
      { number: 1, url: "https://github.com/o/r/pull/1", headRefName: "fix/a" },
      { number: 2, url: "https://github.com/o/r/pull/2" },
    ]);
    expect(parseOpenPrList(stdout)).toEqual([
      { number: 1, url: "https://github.com/o/r/pull/1", headBranch: "fix/a" },
    ]);
  });

  it("skips an element with wrong types", () => {
    const stdout = JSON.stringify([
      { number: "1", url: "https://github.com/o/r/pull/1", headRefName: "fix/a" },
      { number: 2, url: 5, headRefName: "fix/b" },
      { number: 3, url: "https://github.com/o/r/pull/3", headRefName: 9 },
    ]);
    expect(parseOpenPrList(stdout)).toEqual([]);
  });

  it("returns [] for non-JSON", () => {
    expect(parseOpenPrList("not json")).toEqual([]);
  });

  it("returns [] for a non-array JSON value", () => {
    expect(parseOpenPrList("{}")).toEqual([]);
  });
});

describe("parseCommentList", () => {
  it("maps a valid payload with two comments", () => {
    const stdout = JSON.stringify({
      comments: [
        { author: { login: "alice" }, body: "hi", createdAt: "2026-01-01" },
        { author: { login: "bob" }, body: "yo", createdAt: "2026-01-02" },
      ],
    });
    expect(parseCommentList(stdout)).toEqual([
      { author: "alice", body: "hi", createdAt: "2026-01-01" },
      { author: "bob", body: "yo", createdAt: "2026-01-02" },
    ]);
  });

  it("skips a comment missing author.login", () => {
    const stdout = JSON.stringify({
      comments: [
        { author: {}, body: "hi", createdAt: "2026-01-01" },
        { author: { login: "bob" }, body: "yo", createdAt: "2026-01-02" },
      ],
    });
    expect(parseCommentList(stdout)).toEqual([
      { author: "bob", body: "yo", createdAt: "2026-01-02" },
    ]);
  });

  it("skips a comment missing body", () => {
    const stdout = JSON.stringify({
      comments: [{ author: { login: "alice" }, createdAt: "2026-01-01" }],
    });
    expect(parseCommentList(stdout)).toEqual([]);
  });

  it("skips a comment missing createdAt", () => {
    const stdout = JSON.stringify({
      comments: [{ author: { login: "alice" }, body: "hi" }],
    });
    expect(parseCommentList(stdout)).toEqual([]);
  });

  it("returns [] for non-JSON", () => {
    expect(parseCommentList("not json")).toEqual([]);
  });

  it("returns [] when comments is not an array", () => {
    expect(parseCommentList('{"comments":"x"}')).toEqual([]);
  });

  it("returns [] when comments is missing", () => {
    expect(parseCommentList("{}")).toEqual([]);
  });
});

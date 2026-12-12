import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../src/loop/index.js";
import {
  type CheckRun,
  GHOSTRAIL_MARKER,
  commitMessage,
  ghMergePrArgs,
  ghOpenPrArgs,
  hasFailingCheck,
  parseCommentList,
  parseOpenPrList,
  parsePrStatus,
  parsePrUrl,
  prBody,
} from "../../src/publish/index.js";

describe("GHOSTRAIL_MARKER", () => {
  it("is the ghostrail HTML comment marker", () => {
    expect(GHOSTRAIL_MARKER).toBe("<!-- ghostrail -->");
  });
});

describe("hasFailingCheck", () => {
  const check = (partial: Partial<CheckRun>): CheckRun => ({
    name: "build",
    status: "completed",
    ...partial,
  });

  it("is false for an empty check list", () => {
    expect(hasFailingCheck([])).toBe(false);
  });

  it("is false when every check succeeded", () => {
    expect(
      hasFailingCheck([check({ conclusion: "success" }), check({ conclusion: "success" })]),
    ).toBe(false);
  });

  it("is true when at least one check concluded with anything but success", () => {
    expect(
      hasFailingCheck([check({ conclusion: "success" }), check({ conclusion: "failure" })]),
    ).toBe(true);
  });

  it("is false for a check still queued or in progress (no conclusion yet)", () => {
    expect(hasFailingCheck([check({ status: "in_progress" })])).toBe(false);
  });

  it("is true for a cancelled or timed-out check, not just an outright failure", () => {
    expect(hasFailingCheck([check({ conclusion: "cancelled" })])).toBe(true);
    expect(hasFailingCheck([check({ conclusion: "timed_out" })])).toBe(true);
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

  it("emits Closes #<N> for GH-<N> items without a url", () => {
    const item: WorkItem = { id: "GH-42", title: "Fix issue" };
    const result = prBody(item, summary);
    expect(result).toContain(`Factory run for GH-42.\nCloses #42\n\n${GHOSTRAIL_MARKER}`);
  });

  it("emits Closes #<N> when GH-<N> url matches the target repoSlug (case-insensitively)", () => {
    const url = "https://github.com/Acme/App/issues/42";
    const item: WorkItem = { id: "GH-42", title: "Fix issue", url };
    const result = prBody(item, summary, undefined, { repoSlug: "acme/app" });
    expect(result).toContain(`Factory run for GH-42.\n${url}\nCloses #42\n\n${GHOSTRAIL_MARKER}`);
  });

  it("emits Closes <owner>/<repo>#<N> for cross-repo GitHub issues or when repoSlug is omitted", () => {
    const url = "https://github.com/acme/tracker/issues/42";
    const item: WorkItem = { id: "GH-42", title: "Fix issue", url };

    const crossRepo = prBody(item, summary, undefined, { repoSlug: "acme/code" });
    expect(crossRepo).toContain(
      `Factory run for GH-42.\n${url}\nCloses acme/tracker#42\n\n${GHOSTRAIL_MARKER}`,
    );

    const noSlug = prBody(item, summary);
    expect(noSlug).toContain(
      `Factory run for GH-42.\n${url}\nCloses acme/tracker#42\n\n${GHOSTRAIL_MARKER}`,
    );
  });

  it("omits closing keywords for non-GH ids, malformed GH ids, non-GitHub urls, and mismatched issue numbers", () => {
    const cases: WorkItem[] = [
      { id: "TJ-42", title: "Linear", url: "https://linear.app/team/issue/TJ-42" },
      { id: "GH-42", title: "Linear GH team", url: "https://linear.app/acme/issue/GH-42" },
      { id: "GH-42", title: "Mismatched", url: "https://github.com/acme/app/issues/99" },
      { id: "GH-0", title: "Zero" },
      { id: "GH-042", title: "Leading zero" },
      { id: "GH-abc", title: "Non-numeric" },
    ];
    for (const item of cases) {
      expect(prBody(item, summary, undefined, { repoSlug: "acme/app" })).not.toContain("Closes ");
    }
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

describe("ghMergePrArgs", () => {
  it("builds a plain merge-commit invocation for the given PR number", () => {
    expect(ghMergePrArgs(42)).toEqual(["pr", "merge", "42", "--merge"]);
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

  it("preserves authorAssociation when it is a string", () => {
    const stdout = JSON.stringify({
      comments: [
        {
          author: { login: "alice" },
          body: "hi",
          createdAt: "2026-01-01",
          authorAssociation: "OWNER",
        },
        {
          author: { login: "bob" },
          body: "yo",
          createdAt: "2026-01-02",
          authorAssociation: "NONE",
        },
      ],
    });
    expect(parseCommentList(stdout)).toEqual([
      { author: "alice", body: "hi", createdAt: "2026-01-01", authorAssociation: "OWNER" },
      { author: "bob", body: "yo", createdAt: "2026-01-02", authorAssociation: "NONE" },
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

describe("parsePrStatus", () => {
  it("lowercases OPEN/CLOSED/MERGED state", () => {
    expect(parsePrStatus(JSON.stringify({ state: "OPEN", url: "u" })).state).toBe("open");
    expect(parsePrStatus(JSON.stringify({ state: "CLOSED", url: "u" })).state).toBe("closed");
    expect(parsePrStatus(JSON.stringify({ state: "MERGED", url: "u" })).state).toBe("merged");
  });

  it("falls back to open for an unrecognized or missing state", () => {
    expect(parsePrStatus(JSON.stringify({ state: "WEIRD", url: "u" })).state).toBe("open");
    expect(parsePrStatus(JSON.stringify({ url: "u" })).state).toBe("open");
  });

  it("passes through mergedAt when it is a string", () => {
    const status = parsePrStatus(
      JSON.stringify({ state: "MERGED", url: "u", mergedAt: "2026-01-01T00:00:00Z" }),
    );
    expect(status.mergedAt).toBe("2026-01-01T00:00:00Z");
  });

  it("omits mergedAt when null or absent", () => {
    expect(
      parsePrStatus(JSON.stringify({ state: "OPEN", url: "u", mergedAt: null })).mergedAt,
    ).toBeUndefined();
    expect(parsePrStatus(JSON.stringify({ state: "OPEN", url: "u" })).mergedAt).toBeUndefined();
  });

  it("maps a GitHub Actions check run, dropping an unconcluded conclusion", () => {
    const status = parsePrStatus(
      JSON.stringify({
        state: "OPEN",
        url: "u",
        statusCheckRollup: [
          { name: "build", status: "IN_PROGRESS", conclusion: "", detailsUrl: "https://x/1" },
        ],
      }),
    );
    expect(status.checks).toEqual([{ name: "build", status: "in_progress", url: "https://x/1" }]);
  });

  it("maps a concluded GitHub Actions check run", () => {
    const status = parsePrStatus(
      JSON.stringify({
        state: "OPEN",
        url: "u",
        statusCheckRollup: [
          { name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://x/1" },
        ],
      }),
    );
    expect(status.checks).toEqual([
      { name: "build", status: "completed", conclusion: "success", url: "https://x/1" },
    ]);
  });

  it("maps a legacy pending commit status to in_progress with no conclusion", () => {
    const status = parsePrStatus(
      JSON.stringify({
        state: "OPEN",
        url: "u",
        statusCheckRollup: [{ context: "ci/circleci", state: "PENDING", targetUrl: "https://x/2" }],
      }),
    );
    expect(status.checks).toEqual([
      { name: "ci/circleci", status: "in_progress", url: "https://x/2" },
    ]);
  });

  it("maps a legacy concluded commit status to completed with its state as the conclusion", () => {
    const status = parsePrStatus(
      JSON.stringify({
        state: "OPEN",
        url: "u",
        statusCheckRollup: [{ context: "ci/circleci", state: "SUCCESS", targetUrl: "https://x/2" }],
      }),
    );
    expect(status.checks).toEqual([
      { name: "ci/circleci", status: "completed", conclusion: "success", url: "https://x/2" },
    ]);
  });

  it("drops a rollup entry missing its required fields", () => {
    const status = parsePrStatus(
      JSON.stringify({ state: "OPEN", url: "u", statusCheckRollup: [{ status: "COMPLETED" }] }),
    );
    expect(status.checks).toEqual([]);
  });

  it("treats a missing, null, or non-array statusCheckRollup as no checks", () => {
    expect(parsePrStatus(JSON.stringify({ state: "OPEN", url: "u" })).checks).toEqual([]);
    expect(
      parsePrStatus(JSON.stringify({ state: "OPEN", url: "u", statusCheckRollup: null })).checks,
    ).toEqual([]);
    expect(
      parsePrStatus(JSON.stringify({ state: "OPEN", url: "u", statusCheckRollup: "x" })).checks,
    ).toEqual([]);
  });

  it("throws on malformed JSON", () => {
    expect(() => parsePrStatus("not json")).toThrow();
  });

  it("throws when the parsed JSON is not an object", () => {
    expect(() => parsePrStatus("[1,2,3]")).toThrow();
    expect(() => parsePrStatus("null")).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import type { PrComment } from "../../src/publish/index.js";
import {
  isMergeCommand,
  latestTimestamp,
  renderFeedback,
  selectNewComments,
} from "../../src/respond/index.js";

const comment = (overrides: Partial<PrComment> = {}): PrComment => ({
  author: "someone",
  body: "hello world",
  createdAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

describe("selectNewComments", () => {
  it("excludes the bot's own comments by login, case-insensitively", () => {
    const bot = comment({
      author: "GhostRail",
      body: "auto reply",
      createdAt: "2026-01-02T00:00:00Z",
    });
    const human = comment({
      author: "alice",
      body: "please fix",
      createdAt: "2026-01-03T00:00:00Z",
    });
    const result = selectNewComments([bot, human], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([human]);
  });

  it("excludes comments whose immutable authorId matches selfLogins, case-insensitively", () => {
    const bot = comment({
      author: "Ghostrail Display Name",
      authorId: "Bot@Example.com",
      body: "auto reply without marker",
      createdAt: "2026-01-02T00:00:00Z",
    });
    const human = comment({
      author: "Alice",
      authorId: "alice@example.com",
      body: "please fix",
      createdAt: "2026-01-03T00:00:00Z",
    });
    const result = selectNewComments([bot, human], {
      selfLogins: ["bot@example.com"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([human]);
  });

  it("excludes comments whose body contains the marker (substring)", () => {
    const marked = comment({
      author: "bob",
      body: "here is a note <!-- ghostrail --> trailing",
      createdAt: "2026-01-02T00:00:00Z",
    });
    const plain = comment({
      author: "carol",
      body: "no marker here",
      createdAt: "2026-01-03T00:00:00Z",
    });
    const result = selectNewComments([marked, plain], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([plain]);
  });

  it("keeps only comments strictly after `since`; equal createdAt is excluded", () => {
    const before = comment({ author: "a", body: "old", createdAt: "2026-01-01T00:00:00Z" });
    const equal = comment({ author: "b", body: "boundary", createdAt: "2026-02-01T00:00:00Z" });
    const after = comment({ author: "c", body: "new", createdAt: "2026-03-01T00:00:00Z" });
    const result = selectNewComments([before, equal, after], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
      since: "2026-02-01T00:00:00Z",
    });
    expect(result).toEqual([after]);
  });

  it("compares ISO-8601 timestamps with mixed offsets and fractional seconds chronologically", () => {
    // 2026-02-01T01:00:00+02:00 is 2026-01-31T23:00:00Z (before since)
    const earlierWithOffset = comment({
      author: "a",
      body: "before with offset",
      createdAt: "2026-02-01T01:00:00+02:00",
    });
    // Same instant as since, expressed with fractional seconds
    const equalWithMs = comment({
      author: "b",
      body: "equal with ms",
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    // 2026-01-31T20:00:00-05:00 is 2026-02-01T01:00:00Z (after since)
    const laterWithOffset = comment({
      author: "c",
      body: "after with offset",
      createdAt: "2026-01-31T20:00:00-05:00",
    });
    const result = selectNewComments([earlierWithOffset, equalWithMs, laterWithOffset], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
      since: "2026-02-01T00:00:00Z",
    });
    expect(result).toEqual([laterWithOffset]);
  });

  it("applies no time filter when `since` is undefined", () => {
    const c1 = comment({ author: "a", body: "one", createdAt: "2020-01-01T00:00:00Z" });
    const c2 = comment({ author: "b", body: "two", createdAt: "2030-01-01T00:00:00Z" });
    const result = selectNewComments([c1, c2], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([c1, c2]);
  });

  it("preserves input order of the kept comments", () => {
    const c1 = comment({ author: "a", body: "first", createdAt: "2026-01-05T00:00:00Z" });
    const c2 = comment({ author: "b", body: "second", createdAt: "2026-01-02T00:00:00Z" });
    const c3 = comment({ author: "c", body: "third", createdAt: "2026-01-09T00:00:00Z" });
    const result = selectNewComments([c1, c2, c3], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([c1, c2, c3]);
  });

  it("returns [] when all comments are filtered out", () => {
    const bot = comment({ author: "GHOSTRAIL", body: "x", createdAt: "2026-01-02T00:00:00Z" });
    const marked = comment({
      author: "bob",
      body: "<!-- ghostrail -->",
      createdAt: "2026-01-03T00:00:00Z",
    });
    const old = comment({ author: "carol", body: "y", createdAt: "2026-01-01T00:00:00Z" });
    const result = selectNewComments([bot, marked, old], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
      since: "2026-01-01T00:00:00Z",
    });
    expect(result).toEqual([]);
  });

  it("returns all comments when none match any filter", () => {
    const c1 = comment({ author: "alice", body: "hi", createdAt: "2026-01-02T00:00:00Z" });
    const c2 = comment({ author: "bob", body: "there", createdAt: "2026-01-03T00:00:00Z" });
    const result = selectNewComments([c1, c2], {
      selfLogins: ["ghostrail"],
      marker: "<!-- ghostrail -->",
    });
    expect(result).toEqual([c1, c2]);
  });
});

describe("isMergeCommand", () => {
  it("matches the literal phrase, case-insensitively", () => {
    expect(isMergeCommand("resolve conflicts and merge")).toBe(true);
    expect(isMergeCommand("Resolve Conflicts And Merge")).toBe(true);
    expect(isMergeCommand("RESOLVE CONFLICTS AND MERGE")).toBe(true);
  });

  it("matches as a substring anywhere in a longer comment", () => {
    expect(isMergeCommand("Looks good, resolve conflicts and merge please")).toBe(true);
    expect(isMergeCommand("resolve conflicts and merge\n\nthanks!")).toBe(true);
  });

  it("does not match unrelated feedback, including partial phrasing", () => {
    expect(isMergeCommand("please fix the conflicts")).toBe(false);
    expect(isMergeCommand("merge this when you get a chance")).toBe(false);
    expect(isMergeCommand("resolve the issue and merge later")).toBe(false);
    expect(isMergeCommand("")).toBe(false);
  });
});

describe("latestTimestamp", () => {
  it("returns the lexicographically greatest createdAt", () => {
    const c1 = comment({ createdAt: "2026-01-01T00:00:00Z" });
    const c2 = comment({ createdAt: "2026-02-01T00:00:00Z" });
    expect(latestTimestamp([c1, c2])).toEqual("2026-02-01T00:00:00Z");
  });

  it("returns undefined for an empty list", () => {
    expect(latestTimestamp([])).toBeUndefined();
  });

  it("returns the chronologically greatest createdAt across mixed timezone offsets", () => {
    const c1 = comment({ createdAt: "2026-02-01T01:00:00+02:00" }); // 2026-01-31T23:00:00Z
    const c2 = comment({ createdAt: "2026-01-31T20:00:00-05:00" }); // 2026-02-01T01:00:00Z
    expect(latestTimestamp([c1, c2])).toEqual("2026-01-31T20:00:00-05:00");
  });

  it("falls back to lexicographic comparison for unparseable timestamps", () => {
    const c1 = comment({ createdAt: "not-a-date-a" });
    const c2 = comment({ createdAt: "not-a-date-b" });
    expect(latestTimestamp([c1, c2])).toEqual("not-a-date-b");
  });

  it("returns the single element's createdAt", () => {
    const c1 = comment({ createdAt: "2026-05-05T12:34:56Z" });
    expect(latestTimestamp([c1])).toEqual("2026-05-05T12:34:56Z");
  });
});

describe("renderFeedback", () => {
  it("starts with the header line", () => {
    const c1 = comment({ author: "alice", body: "please fix", createdAt: "2026-01-01T00:00:00Z" });
    expect(renderFeedback([c1]).startsWith("# New feedback to address")).toBe(true);
  });

  it("includes the attribution line and the trimmed body without surrounding whitespace", () => {
    const c1 = comment({
      author: "alice",
      body: "  please fix  ",
      createdAt: "2026-01-01T00:00:00Z",
    });
    const result = renderFeedback([c1]);
    expect(result.includes("> from @alice at 2026-01-01T00:00:00Z")).toBe(true);
    expect(result.includes("please fix")).toBe(true);
    expect(result.includes("  please fix  ")).toBe(false);
  });

  it("separates two comments with a '---' separator", () => {
    const c1 = comment({ author: "alice", body: "first", createdAt: "2026-01-01T00:00:00Z" });
    const c2 = comment({ author: "bob", body: "second", createdAt: "2026-01-02T00:00:00Z" });
    expect(renderFeedback([c1, c2]).includes("---")).toBe(true);
  });
});

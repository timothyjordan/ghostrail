import { describe, expect, it } from "vitest";
import { GhHost, parseRepoSlug } from "../../src/publish/gh.js";
import type { PrSpec } from "../../src/publish/githost.js";

type GhResult = { exitCode: number; stdout: string; stderr: string };

/** A fake `gh` runner that records the args of every invocation. */
function makeRunner(stdout: string): {
  run: (args: readonly string[]) => Promise<GhResult>;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run = async (args: readonly string[]): Promise<GhResult> => {
    calls.push([...args]);
    return { exitCode: 0, stdout, stderr: "" };
  };
  return { run, calls };
}

const spec: PrSpec = {
  baseBranch: "main",
  headBranch: "fix/tj-1",
  title: "Fix the bug",
  body: "Fixed it.",
  labels: ["ghostrail"],
  draft: true,
};

/** stdout that `parsePrUrl` accepts. */
const PR_URL_STDOUT = "https://github.com/owner/repo/pull/7";

/** Assert that args end with `--repo <slug>`. */
function expectRepoScoped(args: string[], slug: string): void {
  const idx = args.lastIndexOf("--repo");
  expect(idx).toBeGreaterThanOrEqual(0);
  expect(args[idx + 1]).toBe(slug);
  // "immediately followed by the slug" and at the end of the args array.
  expect(idx).toBe(args.length - 2);
}

describe("parseRepoSlug", () => {
  it.each([
    ["https://github.com/owner/repo.git", "owner/repo"],
    ["https://github.com/owner/repo", "owner/repo"],
    ["git@github.com:owner/repo.git", "owner/repo"],
    ["git@github.com:owner/repo", "owner/repo"],
    ["ssh://git@github.com/owner/repo.git", "owner/repo"],
    ["  https://github.com/owner/repo/  ", "owner/repo"],
  ])("extracts the slug from %j", (remote, expected) => {
    expect(parseRepoSlug(remote)).toBe(expected);
  });

  it.each([
    ["", ""],
    ["not a remote", ""],
    ["owner/repo", ""],
  ])("returns undefined for the unrecognizable input %j", (remote) => {
    expect(parseRepoSlug(remote)).toBeUndefined();
  });
});

describe("GhHost repo scoping", () => {
  describe("constructed WITH a repoSlug", () => {
    const slug = "owner/repo";

    it("scopes openPr to --repo <slug>", async () => {
      const { run, calls } = makeRunner(PR_URL_STDOUT);
      const host = new GhHost(run, slug);
      await host.openPr(spec);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expectRepoScoped(args, slug);
    });

    it("scopes listOpenPrs to --repo <slug>", async () => {
      const { run, calls } = makeRunner("[]");
      const host = new GhHost(run, slug);
      await host.listOpenPrs("ghostrail");
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expectRepoScoped(args, slug);
    });

    it("scopes listComments to --repo <slug>", async () => {
      const { run, calls } = makeRunner("{}");
      const host = new GhHost(run, slug);
      await host.listComments(7);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expectRepoScoped(args, slug);
    });

    it("scopes postComment to --repo <slug>", async () => {
      const { run, calls } = makeRunner("");
      const host = new GhHost(run, slug);
      await host.postComment(7, "a comment");
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expectRepoScoped(args, slug);
    });

    it("still includes the rest of the postComment command besides --repo", async () => {
      const { run, calls } = makeRunner("");
      const host = new GhHost(run, slug);
      await host.postComment(7, "a comment");
      const args = calls.at(-1);
      expect(args).toBeDefined();
      if (args === undefined) return;
      expect(args).toContain("pr");
      expect(args).toContain("comment");
      expect(args).toContain("7");
      expect(args).toContain("--body");
      expect(args).toContain("a comment");
    });
  });

  describe("constructed WITHOUT a repoSlug", () => {
    it("passes no --repo token for openPr", async () => {
      const { run, calls } = makeRunner(PR_URL_STDOUT);
      const host = new GhHost(run);
      await host.openPr(spec);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expect(args).not.toContain("--repo");
    });

    it("passes no --repo token for listOpenPrs", async () => {
      const { run, calls } = makeRunner("[]");
      const host = new GhHost(run);
      await host.listOpenPrs("ghostrail");
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expect(args).not.toContain("--repo");
    });

    it("passes no --repo token for listComments", async () => {
      const { run, calls } = makeRunner("{}");
      const host = new GhHost(run);
      await host.listComments(7);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expect(args).not.toContain("--repo");
    });

    it("passes no --repo token for postComment", async () => {
      const { run, calls } = makeRunner("");
      const host = new GhHost(run);
      await host.postComment(7, "a comment");
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expect(args).not.toContain("--repo");
    });
  });
});

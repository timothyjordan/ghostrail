import { describe, expect, it } from "vitest";
import {
  checkoutFetchedArgs,
  checkoutLocalArgs,
  checkoutNewArgs,
  fetchBranchArgs,
  originUrlArgs,
  resolveRemoteUrl,
  setOriginArgs,
} from "../../src/backend/attach.js";

/**
 * Oracle: TJ-1675. `git clone <local-path>` copies the source's refs/heads and
 * nothing else, so a branch the source knows only as origin/<branch> is absent
 * from the clone and a bare checkout of it fails.
 */
describe("attach arg builders", () => {
  it("fetches exactly one named branch, not everything the remote has", () => {
    const args = fetchBranchArgs("/clone", "ghostrail/tj-1599-cron-issues");
    expect(args).toEqual([
      "git",
      "-C",
      "/clone",
      "fetch",
      "--quiet",
      "--",
      "origin",
      "ghostrail/tj-1599-cron-issues",
    ]);
  });

  it("checks out what was fetched, not a local ref that may not exist", () => {
    // -B from FETCH_HEAD is the whole fix: it works whether or not a local ref
    // survived the clone, and it matches the remote rather than a stale copy.
    expect(checkoutFetchedArgs("/clone", "feature/x")).toEqual([
      "git",
      "-C",
      "/clone",
      "checkout",
      "-B",
      "feature/x",
      "FETCH_HEAD",
    ]);
  });

  it("keeps a plain local checkout available as the offline fallback", () => {
    expect(checkoutLocalArgs("/clone", "feature/x")).toEqual([
      "git",
      "-C",
      "/clone",
      "checkout",
      "feature/x",
    ]);
  });

  it("creates a branch off the base for create mode, unchanged", () => {
    expect(checkoutNewArgs("/clone", "feature/x", "main")).toEqual([
      "git",
      "-C",
      "/clone",
      "checkout",
      "-B",
      "feature/x",
      "main",
    ]);
  });

  it("reads the source repo's origin so the clone can be repointed at it", () => {
    expect(originUrlArgs("/src")).toEqual(["git", "-C", "/src", "remote", "get-url", "origin"]);
  });

  it("repoints a clone's origin at a real URL", () => {
    expect(setOriginArgs("/clone", "https://github.com/o/r")).toEqual([
      "git",
      "-C",
      "/clone",
      "remote",
      "set-url",
      "origin",
      "https://github.com/o/r",
    ]);
  });

  it("passes a branch name containing slashes through untouched", () => {
    // The failing branch was ghostrail/tj-1599-cron-issues: slashes are the
    // normal case for factory branches, not an edge case.
    const branch = "ghostrail/tj-1599-cron-issues";
    expect(fetchBranchArgs("/c", branch)).toContain(branch);
    expect(checkoutFetchedArgs("/c", branch)).toContain(branch);
  });

  it("starts the branch at the fetched commit, so the checkout cannot silently use a stale local ref", () => {
    const args = checkoutFetchedArgs("/c", "feature/x");
    expect(args[args.length - 1]).toBe("FETCH_HEAD");
    expect(args[args.length - 2]).toBe("feature/x");
  });

  it("resolves relative local remote paths against repoPath while preserving URLs, scp remotes, and absolute paths", () => {
    expect(resolveRemoteUrl("", "/work/repo")).toBe("");
    expect(resolveRemoteUrl("../upstream.git", "/work/repo")).toBe("/work/upstream.git");
    expect(resolveRemoteUrl("./sub/origin.git", "/work/repo")).toBe("/work/repo/sub/origin.git");
    expect(resolveRemoteUrl("origin.git", "/work/repo")).toBe("/work/repo/origin.git");
    expect(resolveRemoteUrl("./dir:colon/origin.git", "/work/repo")).toBe(
      "/work/repo/dir:colon/origin.git",
    );
    expect(resolveRemoteUrl("/abs/upstream.git", "/work/repo")).toBe("/abs/upstream.git");
    expect(resolveRemoteUrl("https://github.com/org/repo.git", "/work/repo")).toBe(
      "https://github.com/org/repo.git",
    );
    expect(resolveRemoteUrl("ssh://git@github.com/org/repo.git", "/work/repo")).toBe(
      "ssh://git@github.com/org/repo.git",
    );
    expect(resolveRemoteUrl("file:///abs/upstream.git", "/work/repo")).toBe(
      "file:///abs/upstream.git",
    );
    expect(resolveRemoteUrl("git@github.com:org/repo.git", "/work/repo")).toBe(
      "git@github.com:org/repo.git",
    );
    expect(resolveRemoteUrl("myhost:repo.git", "/work/repo")).toBe("myhost:repo.git");
  });
});

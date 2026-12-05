import { describe, expect, it, vi } from "vitest";
import { GhHost, parsePrReviewList, parsePrStatus } from "../../src/publish/index.js";

describe("GhHost review, draft promotion, and reviewer assignment", () => {
  it("parses formal PR reviews including state, author, body, and timestamp", () => {
    const parsed = parsePrReviewList(
      JSON.stringify({
        reviews: [
          {
            author: { login: "roborev" },
            body: "Missing null check in load.ts",
            submittedAt: "2026-12-01T10:00:00Z",
            state: "CHANGES_REQUESTED",
          },
          {
            author: { login: "coderabbitai[bot]" },
            body: "Looks good",
            submittedAt: "2026-12-01T11:00:00Z",
            state: "APPROVED",
          },
          {
            author: { login: "human" },
            body: "Small nit",
            createdAt: "2026-12-01T12:00:00Z",
            state: "COMMENTED",
          },
        ],
      }),
    );

    expect(parsed).toEqual([
      {
        author: "roborev",
        body: "Missing null check in load.ts",
        createdAt: "2026-12-01T10:00:00Z",
        state: "changes_requested",
      },
      {
        author: "coderabbitai[bot]",
        body: "Looks good",
        createdAt: "2026-12-01T11:00:00Z",
        state: "approved",
      },
      {
        author: "human",
        body: "Small nit",
        createdAt: "2026-12-01T12:00:00Z",
        state: "commented",
      },
    ]);
  });

  it("parses isDraft in parsePrStatus", () => {
    const status = parsePrStatus(
      JSON.stringify({
        state: "OPEN",
        url: "https://github.com/org/repo/pull/7",
        statusCheckRollup: [],
        isDraft: true,
      }),
    );
    expect(status.isDraft).toBe(true);
  });

  it("listPrReviews invokes gh pr view --json reviews with repo scope", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        reviews: [
          {
            author: { login: "roborev" },
            body: "Fix type error",
            submittedAt: "2026-12-01T10:00:00Z",
            state: "CHANGES_REQUESTED",
          },
        ],
      }),
      stderr: "",
    }));
    const host = new GhHost(runner, "org/repo");
    const reviews = await host.listPrReviews(42);
    expect(reviews).toHaveLength(1);
    expect(runner).toHaveBeenCalledWith([
      "pr",
      "view",
      "42",
      "--json",
      "reviews",
      "--repo",
      "org/repo",
    ]);
  });

  it("markPrReady succeeds on exit 0 and is idempotent when PR is already ready", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "Pull request #42 is already ready for review",
    }));
    const host = new GhHost(runner);
    await expect(host.markPrReady(42)).resolves.toBeUndefined();
    expect(runner).toHaveBeenCalledWith(["pr", "ready", "42"]);
  });

  it("markPrReady throws on genuine gh failure", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "HTTP 403 forbidden",
    }));
    const host = new GhHost(runner);
    await expect(host.markPrReady(42)).rejects.toThrow(/403 forbidden/);
  });

  it("requestReviewers calls gh pr edit --add-reviewer and ignores empty lists", async () => {
    const runner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const host = new GhHost(runner, "org/repo");

    await host.requestReviewers(12, []);
    expect(runner).not.toHaveBeenCalled();

    await host.requestReviewers(12, ["octocat", "  hubot  "]);
    expect(runner).toHaveBeenCalledWith([
      "pr",
      "edit",
      "12",
      "--add-reviewer",
      "octocat,hubot",
      "--repo",
      "org/repo",
    ]);
  });
});

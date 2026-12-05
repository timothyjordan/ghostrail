import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkAgentsMd,
  checkCi,
  checkPrReview,
  checkVcs,
  hasFailure,
  probeAgentsMd,
  probeCiWorkflows,
  probePrReviewers,
} from "../../src/doctor/index.js";

describe("five-component doctor readiness checks", () => {
  describe("checkVcs", () => {
    it("fails when git is missing, origin is missing, or worktree is not writable", () => {
      expect(
        checkVcs({
          gitAvailable: false,
          hasOriginRemote: true,
          worktreeDirWritable: true,
          githubAuthAvailable: true,
          openPr: true,
        }).status,
      ).toBe("fail");

      expect(
        checkVcs({
          gitAvailable: true,
          hasOriginRemote: false,
          worktreeDirWritable: true,
          githubAuthAvailable: true,
          openPr: true,
        }).status,
      ).toBe("fail");

      expect(
        checkVcs({
          gitAvailable: true,
          hasOriginRemote: true,
          worktreeDirWritable: false,
          githubAuthAvailable: true,
          openPr: true,
        }).status,
      ).toBe("fail");
    });

    it("fails when GitHub auth is missing and open_pr is true, warns when open_pr is false", () => {
      const withPr = checkVcs({
        gitAvailable: true,
        hasOriginRemote: true,
        worktreeDirWritable: true,
        githubAuthAvailable: false,
        openPr: true,
      });
      expect(withPr.status).toBe("fail");
      expect(withPr.component).toBe("vcs");

      const withoutPr = checkVcs({
        gitAvailable: true,
        hasOriginRemote: true,
        worktreeDirWritable: true,
        githubAuthAvailable: false,
        openPr: false,
      });
      expect(withoutPr.status).toBe("warn");
      expect(withoutPr.fix).toBeDefined();
    });

    it("passes when git, remote, permissions, and GitHub auth are ready", () => {
      const result = checkVcs({
        gitAvailable: true,
        hasOriginRemote: true,
        worktreeDirWritable: true,
        githubAuthAvailable: true,
        openPr: true,
      });
      expect(result.status).toBe("pass");
      expect(result.id).toBe("component:vcs");
    });
  });

  describe("checkCi", () => {
    it("passes when workflow files or recent check runs exist", () => {
      expect(
        checkCi({ workflows: [".github/workflows/ci.yml"], hasRecentCheckRuns: false }).status,
      ).toBe("pass");
      expect(checkCi({ workflows: [], hasRecentCheckRuns: true }).status).toBe("pass");
    });

    it("warns (never fails) with concrete workflow guidance when no CI is detected", () => {
      const result = checkCi({ workflows: [], hasRecentCheckRuns: false });
      expect(result.status).toBe("warn");
      expect(result.component).toBe("ci");
      expect(result.fix).toContain(".github/workflows/ci.yml");
      expect(hasFailure({ checks: [result] })).toBe(false);
    });
  });

  describe("checkPrReview", () => {
    it("passes when [review].reviewers is configured", () => {
      const result = checkPrReview({
        configuredReviewers: ["roborev"],
        detectedReviewers: ["roborev"],
      });
      expect(result.status).toBe("pass");
      expect(result.detail).toContain("roborev");
    });

    it("warns when an external reviewer is detected but not configured", () => {
      const result = checkPrReview({
        configuredReviewers: [],
        detectedReviewers: ["coderabbitai[bot]"],
      });
      expect(result.status).toBe("warn");
      expect(result.fix).toContain("coderabbitai[bot]");
    });

    it("warns (never fails) when no reviewer is configured and notes external integration", () => {
      const result = checkPrReview({
        configuredReviewers: [],
        detectedReviewers: [],
      });
      expect(result.status).toBe("warn");
      expect(result.component).toBe("pr-review");
      expect(result.detail).toContain("does not bundle external reviewers");
      expect(result.fix).toContain("[review].reviewers");
    });
  });

  describe("checkAgentsMd", () => {
    it("warns recommending reporig when AGENTS.md is missing", () => {
      const result = checkAgentsMd({
        hasAgentsMd: false,
        hasReporig: false,
        hasPrecedenceNote: false,
      });
      expect(result.status).toBe("warn");
      expect(result.component).toBe("workflow");
      expect(result.fix).toContain("reporig");
    });

    it("passes when AGENTS.md is present and notes reporig when detected", () => {
      const result = checkAgentsMd({
        hasAgentsMd: true,
        hasReporig: true,
        hasPrecedenceNote: false,
      });
      expect(result.status).toBe("pass");
      expect(result.detail).toContain("reporig detected");
      expect(result.detail).toContain("unattended preamble");
    });
  });
});

describe("filesystem readiness probes", () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(join(tmpdir(), "ghostrail-probes-"));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it("detects GitHub Actions workflows and reviewer references", async () => {
    await mkdir(join(repoPath, ".github", "workflows"), { recursive: true });
    await writeFile(
      join(repoPath, ".github", "workflows", "ci.yml"),
      "name: CI\non: [pull_request]\njobs:\n  review:\n    steps:\n      - run: roborev check\n",
      "utf8",
    );

    const workflows = await probeCiWorkflows(repoPath);
    expect(workflows).toEqual([".github/workflows/ci.yml"]);

    const reviewers = await probePrReviewers({
      repoPath,
      quick: true,
      githubAuthAvailable: false,
    });
    expect(reviewers).toContain("roborev");
  });

  it("detects AGENTS.md, reporig.json, and unattended precedence notes", async () => {
    expect(await probeAgentsMd(repoPath)).toEqual({
      hasAgentsMd: false,
      hasReporig: false,
      hasPrecedenceNote: false,
    });

    await writeFile(
      join(repoPath, "AGENTS.md"),
      "# AGENTS.md\nInside an unattended ghostrail factory run, follow the factory prompt.\n",
      "utf8",
    );
    await mkdir(join(repoPath, ".agents"), { recursive: true });
    await writeFile(join(repoPath, ".agents", "reporig.json"), "{}\n", "utf8");

    expect(await probeAgentsMd(repoPath)).toEqual({
      hasAgentsMd: true,
      hasReporig: true,
      hasPrecedenceNote: true,
    });
  });
});

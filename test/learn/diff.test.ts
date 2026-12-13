import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import {
  buildEligibleDiff,
  findBaselineCommit,
  isEligibleHumanCommit,
} from "../../src/learn/diff.js";

const tempDirs: string[] = [];

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-learn-diff-"));
  tempDirs.push(dir);
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test User"]);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function commitFile(
  repo: string,
  filePath: string,
  content: string,
  subject: string,
  body?: string,
): Promise<string> {
  await writeFile(join(repo, filePath), content, "utf8");
  await git(repo, ["add", "--", filePath]);
  const args = ["commit", "-m", subject];
  if (body !== undefined) args.push("-m", body);
  await git(repo, args);
  return git(repo, ["rev-parse", "HEAD"]);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("isEligibleHumanCommit", () => {
  it("accepts plain human edits and human-comment respond commits", () => {
    expect(isEligibleHumanCommit({ sha: "1", subject: "Tighten intro paragraph", body: "" })).toBe(
      true,
    );
    expect(
      isEligibleHumanCommit({
        sha: "2",
        subject: "respond: address review feedback",
        body: "Ghostrail-Pass: respond\nFeedback-Source: human-comment",
      }),
    ).toBe(true);
    expect(
      isEligibleHumanCommit({
        sha: "3",
        subject: "Revise report from feedback (TJ-42)",
        body: "Feedback-Source: human-comment",
      }),
    ).toBe(true);
    expect(isEligibleHumanCommit({ sha: "4", subject: "Improve error messages", body: "" })).toBe(
      true,
    );
  });

  it("rejects AI baselines, learn commits, automated fixes, roborev, and untagged legacy feedback", () => {
    expect(
      isEligibleHumanCommit({
        sha: "1",
        subject: "feat: write report (TJ-42)",
        body: "Ghostrail-Pass: run\nGhostrail-Item: TJ-42",
      }),
    ).toBe(false);
    expect(isEligibleHumanCommit({ sha: "2", subject: "Draft: TJ-42 report", body: "" })).toBe(
      false,
    );
    expect(
      isEligibleHumanCommit({
        sha: "3",
        subject: "learn: improve factory instructions from TJ-42",
        body: "Ghostrail-Pass: learn",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "4",
        subject: "Improve research instructions from TJ-42",
        body: "",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({ sha: "5", subject: "Lint fix: prose linter pass", body: "" }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "6",
        subject: "respond: fix CI and automated review findings",
        body: "Ghostrail-Pass: respond\nFeedback-Source: automated",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "7",
        subject: "Address review",
        body: "Triggered by roborev",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "8",
        subject: "Automated fix",
        body: "Automated-Review: true",
      }),
    ).toBe(false);
    expect(
      isEligibleHumanCommit({
        sha: "9",
        subject: "Revise report from feedback",
        body: "",
      }),
    ).toBe(false);
  });
});

describe("findBaselineCommit and buildEligibleDiff", () => {
  it("extracts a clean diff between Ghostrail-Pass: run baseline and a human edit", async () => {
    const repo = await makeTempRepo();
    const baseSha = await commitFile(
      repo,
      "report.md",
      "# Report\n\nOriginal AI line.\n",
      "docs: draft report (TJ-42)",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-42",
    );
    const editSha = await commitFile(
      repo,
      "report.md",
      "# Report\n\nSharper human line.\n",
      "Tighten opening sentence",
    );

    const baseline = await findBaselineCommit(repo, "main", "report.md");
    expect(baseline?.sha).toBe(baseSha);

    const diff = await buildEligibleDiff(repo, "main", "report.md");
    expect(diff).toBeDefined();
    expect(diff?.baselineSha).toBe(baseSha);
    expect(diff?.latestSha).toBe(editSha);
    expect(diff?.mode).toBe("clean");
    expect(diff?.diff).toContain("-Original AI line.");
    expect(diff?.diff).toContain("+Sharper human line.");
  });

  it("supports legacy Draft: baseline and Feedback-Source: human-comment revisions", async () => {
    const repo = await makeTempRepo();
    const baseSha = await commitFile(repo, "post.md", "Line 1\nLine 2\n", "Draft: TJ-99 post");
    const editSha = await commitFile(
      repo,
      "post.md",
      "Line 1 revised\nLine 2\n",
      "Revise report from feedback",
      "Feedback-Source: human-comment",
    );

    const diff = await buildEligibleDiff(repo, "main", "post.md");
    expect(diff?.baselineSha).toBe(baseSha);
    expect(diff?.latestSha).toBe(editSha);
    expect(diff?.mode).toBe("clean");
    expect(diff?.diff).toContain("+Line 1 revised");
  });

  it("filters out intervening automated commits while keeping human edits (Review Focus #2)", async () => {
    const repo = await makeTempRepo();
    const baseSha = await commitFile(
      repo,
      "report.md",
      "Line A\nLine B\nLine C\n",
      "Draft: TJ-55 report",
    );
    await commitFile(repo, "report.md", "Line A human1\nLine B\nLine C\n", "Human edit 1");
    await commitFile(
      repo,
      "report.md",
      "Line A human1\nLine B automated-lint\nLine C\n",
      "Lint fix: prose linter pass",
      "Feedback-Source: automated",
    );
    const latestHumanSha = await commitFile(
      repo,
      "report.md",
      "Line A human1\nLine B automated-lint\nLine C human2\n",
      "Human edit 2",
    );
    // Trailing automated commit after latest human edit must also be ignored
    await commitFile(
      repo,
      "report.md",
      "Line A human1\nLine B automated-lint\nLine C human2\nTrailing bot\n",
      "respond: fix CI and automated review findings",
      "Ghostrail-Pass: respond\nFeedback-Source: automated",
    );

    const diff = await buildEligibleDiff(repo, "main", "report.md");
    expect(diff).toBeDefined();
    expect(diff?.baselineSha).toBe(baseSha);
    expect(diff?.latestSha).toBe(latestHumanSha);
    expect(diff?.mode).toBe("filtered");
    expect(diff?.diff).toContain("+Line A human1");
    expect(diff?.diff).toContain("+Line C human2");
    expect(diff?.diff).not.toContain("+Line B automated-lint");
    expect(diff?.diff).not.toContain("Trailing bot");
  });

  it("returns undefined when there are no human edits after the baseline", async () => {
    const repo = await makeTempRepo();
    await commitFile(
      repo,
      "report.md",
      "AI draft only\n",
      "docs: write report (TJ-77)",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-77",
    );
    await commitFile(
      repo,
      "report.md",
      "AI draft + lint\n",
      "Lint fix: prose linter pass",
      "Feedback-Source: automated",
    );

    const diff = await buildEligibleDiff(repo, "main", "report.md");
    expect(diff).toBeUndefined();
  });

  it("returns undefined when a file has no baseline commit (human-authored or squash-merged)", async () => {
    const repo = await makeTempRepo();
    await commitFile(repo, "notes.md", "Hand written v1\n", "Add personal notes");
    await commitFile(repo, "notes.md", "Hand written v2\n", "Update personal notes");

    expect(await findBaselineCommit(repo, "main", "notes.md")).toBeUndefined();
    expect(await buildEligibleDiff(repo, "main", "notes.md")).toBeUndefined();
  });
});

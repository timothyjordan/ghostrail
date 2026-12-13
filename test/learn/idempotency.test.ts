import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import type { LearnCandidate } from "../../src/learn/discover.js";
import {
  LEARN_INPUTS_MARKER_PREFIX,
  computeInputsKey,
  isAlreadyHandled,
} from "../../src/learn/idempotency.js";
import type { BranchPrSummary, GitHost } from "../../src/publish/githost.js";

const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-learn-idemp-"));
  tempDirs.push(dir);
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test User"]);
  await writeFile(join(dir, "README.md"), "init\n", "utf8");
  await git(dir, ["add", "README.md"]);
  await git(dir, ["commit", "-m", "init"]);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_CANDIDATE: LearnCandidate = {
  identifier: "TJ-42",
  branch: "learn/TJ-42",
  files: [
    {
      path: "reports/TJ-42.md",
      baselineSha: "aaaa1111",
      latestSha: "bbbb2222",
      baselineBlob: "AI draft",
      mode: "clean",
      diff: "-AI draft\n+Human edit",
    },
  ],
};

function stubHost(prs: BranchPrSummary[]): GitHost {
  return {
    openPr: vi.fn(),
    listOpenPrs: vi.fn(async () => []),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => []),
    postComment: vi.fn(async () => {}),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
    mergePr: vi.fn(async () => {}),
    listPrsByBranch: vi.fn(async () => prs),
  };
}

describe("computeInputsKey and isAlreadyHandled", () => {
  it("computes a stable versioned SHA-256 key that changes when diff or comments change", () => {
    const k1 = computeInputsKey(SAMPLE_CANDIDATE, ["comment A"]);
    const k2 = computeInputsKey(SAMPLE_CANDIDATE, ["comment A"]);
    const k3 = computeInputsKey(SAMPLE_CANDIDATE, ["comment A", "comment B"]);
    const [firstFile] = SAMPLE_CANDIDATE.files;
    expect(firstFile).toBeDefined();
    const k4 = computeInputsKey(
      {
        ...SAMPLE_CANDIDATE,
        files: [
          {
            path: firstFile?.path ?? "reports/TJ-42.md",
            baselineSha: firstFile?.baselineSha ?? "aaaa1111",
            latestSha: firstFile?.latestSha ?? "bbbb2222",
            baselineBlob: firstFile?.baselineBlob ?? "AI draft",
            mode: "clean",
            diff: "-AI draft\n+Different edit",
          },
        ],
      },
      ["comment A"],
    );

    expect(k1).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
  });

  it("detects ghostrail-learn-inputs-sha and legacy improve-inputs-sha markers in PR bodies", async () => {
    const repo = await makeTempRepo();
    const key = computeInputsKey(SAMPLE_CANDIDATE, []);

    const ghostrailPrHost = stubHost([
      {
        number: 5,
        state: "closed",
        headBranch: "learn/TJ-42",
        body: `Summary\n<!-- ${LEARN_INPUTS_MARKER_PREFIX}: ${key} -->`,
      },
    ]);
    expect(
      await isAlreadyHandled({
        host: ghostrailPrHost,
        repoPath: repo,
        ref: "main",
        branch: "learn/TJ-42",
        key,
      }),
    ).toBe(true);

    const legacyPrHost = stubHost([
      {
        number: 6,
        state: "merged",
        headBranch: "improve/TJ-42",
        body: `Legacy\n<!-- improve-inputs-sha: ${key} -->`,
      },
    ]);
    expect(
      await isAlreadyHandled({
        host: legacyPrHost,
        repoPath: repo,
        ref: "main",
        branch: "improve/TJ-42",
        key,
      }),
    ).toBe(true);

    const missHost = stubHost([
      {
        number: 7,
        state: "open",
        headBranch: "learn/TJ-42",
        body: `Old\n<!-- ${LEARN_INPUTS_MARKER_PREFIX}: v1:other -->`,
      },
    ]);
    expect(
      await isAlreadyHandled({
        host: missHost,
        repoPath: repo,
        ref: "main",
        branch: "learn/TJ-42",
        key,
      }),
    ).toBe(false);
  });

  it("detects Inputs-SHA trailer in merged base-branch git history", async () => {
    const repo = await makeTempRepo();
    const key = computeInputsKey(SAMPLE_CANDIDATE, []);
    await writeFile(join(repo, "rules.md"), "updated\n", "utf8");
    await git(repo, ["add", "rules.md"]);
    await git(repo, [
      "commit",
      "-m",
      "learn: improve factory instructions from TJ-42",
      "-m",
      `Ghostrail-Pass: learn\nInputs-SHA: ${key}`,
    ]);

    expect(
      await isAlreadyHandled({
        host: stubHost([]),
        repoPath: repo,
        ref: "main",
        branch: "learn/TJ-42",
        key,
      }),
    ).toBe(true);
  });
});

import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import { gatherHumanComments } from "../../src/learn/comments.js";
import { discoverLearnCandidates, extractItemIdentifier } from "../../src/learn/discover.js";
import type { Comment, Source } from "../../src/loop/ports.js";
import type { GitHost, PrComment } from "../../src/publish/githost.js";

const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await spawnCollect(["git", "-C", cwd, "-c", "core.hooksPath=/dev/null", ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-learn-discover-"));
  tempDirs.push(dir);
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test User"]);
  return dir;
}

async function commitFiles(
  repo: string,
  files: Record<string, string | null>,
  subject: string,
  body?: string,
): Promise<string> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    if (content === null) {
      await unlink(abs);
      await git(repo, ["rm", "--", rel]);
    } else {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
      await git(repo, ["add", "--", rel]);
    }
  }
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

describe("extractItemIdentifier", () => {
  it("prioritizes Ghostrail-Item trailer, then subject (ID), then basename ID, then slug", () => {
    expect(
      extractItemIdentifier(
        { sha: "1", subject: "fix: thing (TJ-10)", body: "Ghostrail-Item: TJ-99" },
        "2026-12-13-TJ-11-report.md",
      ),
    ).toBe("TJ-99");
    expect(
      extractItemIdentifier({ sha: "1", subject: "fix: thing (GH-42)", body: "" }, "src/foo.ts"),
    ).toBe("GH-42");
    expect(
      extractItemIdentifier(
        { sha: "1", subject: "Draft: research report", body: "" },
        "reports/2026-12-13-TJ-2318-plan.md",
      ),
    ).toBe("TJ-2318");
    expect(
      extractItemIdentifier(
        { sha: "1", subject: "Draft: untagged report", body: "" },
        "reports/My Cool Topic.md",
      ),
    ).toBe("my-cool-topic");
  });
});

describe("discoverLearnCandidates", () => {
  it("filters include_paths, exclude_paths, targets, deleted files, and groups multi-file items", async () => {
    const repo = await makeTempRepo();

    // Target file (must never be treated as a learning source even if edited)
    await commitFiles(
      repo,
      { "reference/rules.md": "v1\n" },
      "Draft: rules",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-1",
    );
    await commitFiles(repo, { "reference/rules.md": "v2\n" }, "Edit rules");

    // Excluded file
    await commitFiles(
      repo,
      { "README.md": "readme v1\n" },
      "Draft: readme",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-2",
    );
    await commitFiles(repo, { "README.md": "readme v2\n" }, "Edit readme");

    // Deleted file
    await commitFiles(
      repo,
      { "reports/deleted.md": "gone v1\n" },
      "Draft: deleted",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-3",
    );
    await commitFiles(repo, { "reports/deleted.md": "gone v2\n" }, "Edit deleted");
    await commitFiles(repo, { "reports/deleted.md": null }, "Remove deleted");

    // Multi-file code/report item sharing Ghostrail-Item: TJ-42
    await commitFiles(
      repo,
      {
        "reports/b.md": "B1\n",
        "reports/a.md": "A1\n",
        "reports/skip.txt": "txt1\n",
      },
      "feat: multi-file draft (TJ-42)",
      "Ghostrail-Pass: run\nGhostrail-Item: TJ-42",
    );
    await commitFiles(
      repo,
      {
        "reports/b.md": "B2\n",
        "reports/a.md": "A2\n",
        "reports/skip.txt": "txt2\n",
      },
      "Human polish on TJ-42",
    );

    const candidates = await discoverLearnCandidates({
      repoPath: repo,
      ref: "main",
      lookbackDays: 90,
      targets: ["reference/**"],
      includePaths: ["**/*.md"],
      excludePaths: ["README.md"],
      branchPrefix: "improve",
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.identifier).toBe("TJ-42");
    expect(candidates[0]?.branch).toBe("improve/TJ-42");
    expect(candidates[0]?.files.map((f) => f.path)).toEqual(["reports/a.md", "reports/b.md"]);

    const filteredOut = await discoverLearnCandidates({
      repoPath: repo,
      ref: "main",
      lookbackDays: 90,
      targets: ["reference/**"],
      includePaths: ["**/*.md"],
      excludePaths: ["README.md"],
      branchPrefix: "learn",
      onlyFilter: "TJ-999",
    });
    expect(filteredOut).toHaveLength(0);

    const filteredIn = await discoverLearnCandidates({
      repoPath: repo,
      ref: "main",
      lookbackDays: 90,
      targets: ["reference/**"],
      includePaths: ["**/*.md"],
      excludePaths: ["README.md"],
      branchPrefix: "learn",
      onlyFilter: "reports/a.md",
    });
    expect(filteredIn).toHaveLength(1);
  });
});

describe("gatherHumanComments", () => {
  it("gathers human tracker and PR comments while filtering bots, markers, and ignored authors", async () => {
    const trackerComments: Comment[] = [
      { author: "timothy", body: "Please cite primary sources", createdAt: "2026-12-01T00:00:00Z" },
      {
        author: "timothy",
        body: "Automated reply\n<!-- ghostrail -->",
        createdAt: "2026-12-01T00:01:00Z",
      },
      {
        author: "timothy",
        body: "Bot reply\n<!-- research-bot -->",
        createdAt: "2026-12-01T00:02:00Z",
      },
      { author: "linear", body: "Linear linkback", createdAt: "2026-12-01T00:03:00Z" },
    ];
    const prComments: PrComment[] = [
      { author: "timothy", body: "Cut the fluff in section 2", createdAt: "2026-12-01T01:00:00Z" },
      {
        author: "timothy",
        body: "## roborev findings\n<!-- roborev-pr-comment -->",
        createdAt: "2026-12-01T01:01:00Z",
      },
      { author: "dependabot[bot]", body: "Bump", createdAt: "2026-12-01T01:02:00Z" },
    ];
    const inlineComments: PrComment[] = [
      {
        author: "timothy",
        body: "Avoid vague adjectives here",
        path: "reports/a.md",
        line: 14,
        createdAt: "2026-12-01T01:05:00Z",
      },
    ];

    const source: Partial<Source> = {
      listComments: vi.fn(async () => trackerComments),
    };
    const host: Partial<GitHost> = {
      listComments: vi.fn(async () => prComments),
      listReviewComments: vi.fn(async () => inlineComments),
    };

    const result = await gatherHumanComments({
      identifier: "TJ-42",
      sourceKind: "linear",
      source: source as Source,
      host: host as GitHost,
      mergePrNumber: 88,
      ignoredAuthors: ["linear"],
    });

    expect(result.complete).toBe(true);
    expect(result.comments).toHaveLength(3);
    expect(result.comments[0]).toContain("Please cite primary sources");
    expect(result.comments[1]).toContain("Cut the fluff in section 2");
    expect(result.comments[2]).toContain("Avoid vague adjectives here");
  });

  it("reports complete=false on tracker and host errors without throwing", async () => {
    const source: Partial<Source> = {
      listComments: vi.fn(async () => {
        throw new Error("Linear unreachable");
      }),
    };
    const host: Partial<GitHost> = {
      listComments: vi.fn(async () => {
        throw new Error("GitHub timeout");
      }),
    };
    const result = await gatherHumanComments({
      identifier: "TJ-42",
      sourceKind: "linear",
      source: source as Source,
      host: host as GitHost,
      mergePrNumber: 10,
      ignoredAuthors: [],
    });
    expect(result).toEqual({ comments: [], complete: false });
  });
});

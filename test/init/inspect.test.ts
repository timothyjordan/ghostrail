import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectRepoReadiness } from "../../src/init/inspect.js";

describe("inspectRepoReadiness", () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(join(tmpdir(), "ghostrail-inspect-"));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it("reports empty defaults for a bare directory without modifying it", async () => {
    const result = await inspectRepoReadiness(repoPath, {
      probeBinary: async () => false,
    });
    expect(result).toEqual({
      hasAgentsMd: false,
      hasReporig: false,
      ciProviders: [],
      detectedReviewers: [],
      detectedGateCommands: [],
      availableAgentBinaries: [],
    });
  });

  it("detects AGENTS.md, reporig, GitHub Actions, reviewers, pnpm scripts, and agent CLIs", async () => {
    await writeFile(join(repoPath, "AGENTS.md"), "# AGENTS.md\n", "utf8");
    await mkdir(join(repoPath, ".agents"), { recursive: true });
    await writeFile(join(repoPath, ".agents", "reporig.json"), "{}\n", "utf8");
    await mkdir(join(repoPath, ".github", "workflows"), { recursive: true });
    await writeFile(
      join(repoPath, ".github", "workflows", "ci.yml"),
      "name: CI\njobs:\n  review:\n    steps:\n      - run: roborev\n",
      "utf8",
    );
    await writeFile(join(repoPath, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    await writeFile(
      join(repoPath, "package.json"),
      JSON.stringify({
        scripts: {
          lint: "biome check .",
          typecheck: "tsc --noEmit",
          "test:unit": "vitest run",
          test: "vitest",
          build: "tsup",
        },
      }),
      "utf8",
    );

    const result = await inspectRepoReadiness(repoPath, {
      probeBinary: async (bin) => bin === "claude" || bin === "codex",
    });

    expect(result.hasAgentsMd).toBe(true);
    expect(result.hasReporig).toBe(true);
    expect(result.ciProviders).toEqual(["github-actions"]);
    expect(result.detectedReviewers).toEqual(["roborev"]);
    expect(result.detectedGateCommands).toEqual([
      "pnpm lint",
      "pnpm typecheck",
      "pnpm test:unit",
      "pnpm build",
    ]);
    expect(result.availableAgentBinaries).toEqual(["claude-code", "codex"]);
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { releaseEnabledFor } from "../../src/cli/commands.js";
import { deploymentConfigPath, repoIdForDeployment } from "../../src/config/deployment.js";

/**
 * Oracle: specs/release-pass.spec.md, "The dashboard release button" —
 * `releaseEnabled` gates the button and is false for anything that cannot be
 * read or parsed, the same leniency `ghostrailHealth` already has.
 */

const VALID_BASELINE = `
[factory]
name = "releasebtn"
base_branch = "main"

[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"
prompt = "prompts/fix-bug.md"

[backend]
kind = "local-worktree"

[gate]
commands = ["pnpm test:unit"]

[guardrails]
max_items_per_run = 2
budget_usd_per_item = 5
timeout = "30m"

[output]
open_pr = true
auto_merge = false
`;

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "ghostrail-release-enabled-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("releaseEnabledFor", () => {
  it("is false when there is no ghostrail.toml at all", async () => {
    expect(await releaseEnabledFor(repo)).toBe(false);
  });

  it("is false when ghostrail.toml has no [release] section", async () => {
    await writeFile(join(repo, "ghostrail.toml"), VALID_BASELINE, "utf8");
    expect(await releaseEnabledFor(repo)).toBe(false);
  });

  it("is true when [release] is configured", async () => {
    await writeFile(
      join(repo, "ghostrail.toml"),
      `${VALID_BASELINE}\n[release]\nprompt = "prompts/release.md"\n`,
      "utf8",
    );
    expect(await releaseEnabledFor(repo)).toBe(true);
  });

  it("is false when the config fails to parse", async () => {
    await writeFile(join(repo, "ghostrail.toml"), "not valid toml [[[", "utf8");
    expect(await releaseEnabledFor(repo)).toBe(false);
  });

  it("is false when [release] is present but missing its required prompt", async () => {
    await writeFile(join(repo, "ghostrail.toml"), `${VALID_BASELINE}\n[release]\n`, "utf8");
    expect(await releaseEnabledFor(repo)).toBe(false);
  });

  it("reads [release] from layered deployment config overrides", async () => {
    const globalHome = await mkdtemp(join(tmpdir(), "ghostrail-release-home-"));
    try {
      await writeFile(join(repo, "ghostrail.toml"), VALID_BASELINE, "utf8");
      const repoId = repoIdForDeployment(repo);
      const deployPath = deploymentConfigPath(globalHome, repoId);
      await mkdir(join(deployPath, ".."), { recursive: true });
      await writeFile(deployPath, '[release]\nprompt = "prompts/release.md"\n', "utf8");

      expect(await releaseEnabledFor(repo, { GHOSTRAIL_HOME: globalHome })).toBe(true);
    } finally {
      await rm(globalHome, { recursive: true, force: true });
    }
  });
});

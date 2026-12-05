import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";
import type { DoctorReport } from "../../src/doctor/types.js";
import { buildInitDefaults, renderReadinessSummary, runInitWizard } from "../../src/init/wizard.js";

describe("init wizard and readiness summary", () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(join(tmpdir(), "ghostrail-wizard-"));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it("prefers explicit agent override, then first detected binary, then claude-code", () => {
    const inspection = {
      hasAgentsMd: false,
      hasReporig: false,
      ciProviders: [],
      detectedReviewers: ["roborev"],
      detectedGateCommands: ["pnpm lint"],
      availableAgentBinaries: ["codex" as const],
    };

    expect(buildInitDefaults(inspection).agentKind).toBe("codex");
    expect(buildInitDefaults(inspection, { agentKind: "antigravity" }).agentKind).toBe(
      "antigravity",
    );
    expect(buildInitDefaults(inspection).recommendReporig).toBe(true);
  });

  it("renders a five-component readiness summary recommending reporig when AGENTS.md is absent", () => {
    const report: DoctorReport = {
      checks: [
        {
          id: "component:ci",
          label: "ci checks",
          component: "ci",
          status: "warn",
          detail: "no CI detected",
          fix: "add .github/workflows/ci.yml",
        },
        {
          id: "component:agents-md",
          label: "agents & reporig",
          component: "workflow",
          status: "warn",
          detail: "no AGENTS.md found",
          fix: "run reporig",
        },
      ],
    };

    const output = renderReadinessSummary(
      {
        hasAgentsMd: false,
        hasReporig: false,
        ciProviders: [],
        detectedReviewers: [],
        detectedGateCommands: [],
        availableAgentBinaries: [],
      },
      report,
    );

    expect(output).toContain("Factory readiness summary:");
    expect(output).toContain("[WARN] ci checks");
    expect(output).toContain("npx reporig");
    expect(output).toContain("Recommended next steps:");
    expect(output).toContain("add .github/workflows/ci.yml");
  });

  it("never overwrites or modifies an existing AGENTS.md during cmdInit", async () => {
    const originalAgentsMd = "# Custom AGENTS.md\nDo not touch this content.\n";
    await writeFile(join(repoPath, "AGENTS.md"), originalAgentsMd, "utf8");

    const out: string[] = [];
    const err: string[] = [];
    const code = await cmdInit(
      ["code", "--repo", repoPath, "--yes", "--agent", "codex"],
      { out: (s) => out.push(s), err: (s) => err.push(s) },
      repoPath,
      { HOME: repoPath },
    );

    expect(code).toBe(0);
    expect(await readFile(join(repoPath, "AGENTS.md"), "utf8")).toBe(originalAgentsMd);
    const toml = await readFile(join(repoPath, "ghostrail.toml"), "utf8");
    expect(toml).toContain('kind = "codex"');
    expect(toml).toContain("[review]");
    expect(toml).toContain("open_as_draft_until_green = true");
    expect(out.join("")).toContain("Factory readiness summary:");
  });

  it("runInitWizard inspects without mutating the repo", async () => {
    const result = await runInitWizard(
      { repoPath, interactive: false },
      { probeBinary: async () => false },
    );
    expect(result.defaults.agentKind).toBe("claude-code");
    expect(result.defaults.recommendReporig).toBe(true);
  });
});

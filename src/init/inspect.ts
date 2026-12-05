import { access } from "node:fs/promises";
import { join } from "node:path";
import { spawnCollect } from "../backend/proc.js";
import {
  probeAgentsMd,
  probeCiWorkflows,
  probePrReviewers,
  readPackageScripts,
} from "../doctor/probes.js";

export type KnownAgentKind = "claude-code" | "antigravity" | "muse" | "codex";

export interface RepoInspection {
  hasAgentsMd: boolean;
  hasReporig: boolean;
  ciProviders: string[];
  detectedReviewers: string[];
  detectedGateCommands: string[];
  availableAgentBinaries: KnownAgentKind[];
}

export interface InspectDeps {
  probeBinary?: (binary: string) => Promise<boolean>;
}

const AGENT_BINARIES: readonly { kind: KnownAgentKind; binary: string }[] = [
  { kind: "claude-code", binary: "claude" },
  { kind: "antigravity", binary: "agy" },
  { kind: "muse", binary: "muse" },
  { kind: "codex", binary: "codex" },
];

async function defaultProbeBinary(binary: string): Promise<boolean> {
  const result = await spawnCollect(["which", binary]);
  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function detectPackageManagerPrefix(repoPath: string): Promise<string> {
  if (await fileExists(join(repoPath, "pnpm-lock.yaml"))) return "pnpm";
  if (await fileExists(join(repoPath, "yarn.lock"))) return "yarn";
  return "npm run";
}

function detectCiProviders(workflows: readonly string[]): string[] {
  const providers = new Set<string>();
  for (const rel of workflows) {
    if (rel.startsWith(".github/workflows/")) providers.add("github-actions");
    else if (rel === ".gitlab-ci.yml") providers.add("gitlab-ci");
    else if (rel === ".circleci/config.yml") providers.add("circleci");
  }
  return [...providers];
}

/**
 * Inspect a repository before scaffolding or summarizing setup readiness.
 * Never mutates the repository or touches AGENTS.md.
 */
export async function inspectRepoReadiness(
  repoPath: string,
  deps: InspectDeps = {},
): Promise<RepoInspection> {
  const probeBinary = deps.probeBinary ?? defaultProbeBinary;

  const [agentsMd, workflows, reviewers, scripts, pmPrefix] = await Promise.all([
    probeAgentsMd(repoPath),
    probeCiWorkflows(repoPath),
    probePrReviewers({ repoPath, quick: true, githubAuthAvailable: false }),
    readPackageScripts(repoPath),
    detectPackageManagerPrefix(repoPath),
  ]);

  const detectedGateCommands: string[] = [];
  if (scripts !== undefined) {
    const candidates = ["lint", "typecheck", "test:unit", "test", "build"] as const;
    const hasUnit = "test:unit" in scripts;
    for (const name of candidates) {
      if (name === "test" && hasUnit) continue;
      if (name in scripts) {
        detectedGateCommands.push(`${pmPrefix} ${name}`);
      }
    }
  }

  const availableAgentBinaries: KnownAgentKind[] = [];
  for (const entry of AGENT_BINARIES) {
    if (await probeBinary(entry.binary)) {
      availableAgentBinaries.push(entry.kind);
    }
  }

  return {
    hasAgentsMd: agentsMd.hasAgentsMd,
    hasReporig: agentsMd.hasReporig,
    ciProviders: detectCiProviders(workflows),
    detectedReviewers: reviewers,
    detectedGateCommands,
    availableAgentBinaries,
  };
}

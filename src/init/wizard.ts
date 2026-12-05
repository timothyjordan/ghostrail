import type { DoctorReport } from "../doctor/types.js";
import {
  type InspectDeps,
  type KnownAgentKind,
  type RepoInspection,
  inspectRepoReadiness,
} from "./inspect.js";

export interface InitWizardOptions {
  repoPath: string;
  interactive: boolean;
  agentKind?: KnownAgentKind;
  template?: "code" | "content";
  quickDoctor?: boolean;
}

export interface InitDefaults {
  agentKind: KnownAgentKind;
  template: "code" | "content";
  gateCommands: string[];
  reviewers: string[];
  recommendReporig: boolean;
}

/**
 * Derive sensible defaults from a repo inspection and any explicit CLI
 * overrides. Pure so both interactive and non-interactive paths share one rule.
 */
export function buildInitDefaults(
  inspection: RepoInspection,
  overrides: { agentKind?: KnownAgentKind; template?: "code" | "content" } = {},
): InitDefaults {
  const agentKind = overrides.agentKind ?? inspection.availableAgentBinaries[0] ?? "claude-code";
  return {
    agentKind,
    template: overrides.template ?? "code",
    gateCommands: [...inspection.detectedGateCommands],
    reviewers: [...inspection.detectedReviewers],
    recommendReporig: !inspection.hasAgentsMd || !inspection.hasReporig,
  };
}

/**
 * Render the end-of-init five-component readiness summary. Highlights any
 * missing components with concrete next steps and recommends `reporig` when
 * `AGENTS.md` or `.agents/reporig.json` is absent.
 */
export function renderReadinessSummary(inspection: RepoInspection, report: DoctorReport): string {
  const lines: string[] = ["", "Factory readiness summary:"];

  const componentChecks = report.checks.filter((check) => check.component !== undefined);
  for (const check of componentChecks) {
    lines.push(`  [${check.status.toUpperCase()}] ${check.label}: ${check.detail}`);
  }

  if (!inspection.hasAgentsMd) {
    lines.push(
      "  tip: run `npx reporig` (or the reporig skill) to scaffold AGENTS.md workflow rules and verification commands.",
    );
  } else if (!inspection.hasReporig) {
    lines.push(
      "  tip: AGENTS.md was preserved untouched. You can also run `reporig` to manage repo skills and workflow rules.",
    );
  }

  const actionable = report.checks.filter(
    (check) => (check.status === "fail" || check.status === "warn") && check.fix !== undefined,
  );
  if (actionable.length > 0) {
    lines.push("", "Recommended next steps:");
    for (const [index, check] of actionable.entries()) {
      lines.push(`  ${index + 1}. (${check.label}) ${check.fix}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export interface InitWizardResult {
  inspection: RepoInspection;
  defaults: InitDefaults;
}

/**
 * Run the repo inspection and resolve defaults for `ghostrail init`.
 * Never modifies `AGENTS.md` or `.agents/reporig.json`.
 */
export async function runInitWizard(
  options: InitWizardOptions,
  deps: InspectDeps = {},
): Promise<InitWizardResult> {
  const inspection = await inspectRepoReadiness(options.repoPath, deps);
  const defaults = buildInitDefaults(inspection, {
    ...(options.agentKind === undefined ? {} : { agentKind: options.agentKind }),
    ...(options.template === undefined ? {} : { template: options.template }),
  });
  return { inspection, defaults };
}

import type { ReviewGateConfig } from "../config/schema.js";
import {
  type CheckRun,
  GHOSTRAIL_MARKER,
  NON_FAILING_CONCLUSIONS,
  type PrReviewFinding,
  type PrStatus,
} from "../publish/githost.js";

export const GREEN_GATE_READY_MARKER = "<!-- ghostrail-green-gate:ready -->";
export const GREEN_GATE_ESCALATED_MARKER = "<!-- ghostrail-green-gate:escalated -->";

export type GreenGateDecision =
  | { state: "pending"; reason: string }
  | {
      state: "needs_fix";
      failingChecks: CheckRun[];
      reviewFindings: PrReviewFinding[];
    }
  | {
      state: "escalated";
      attempts: number;
      failingChecks: CheckRun[];
      reviewFindings: PrReviewFinding[];
    }
  | { state: "green" };

export interface GreenGateInput {
  config: ReviewGateConfig;
  status: PrStatus;
  /** Reviews and comments posted by configured automated reviewers after `lastPushAt`. */
  reviewerFindings: readonly PrReviewFinding[];
  /** Timestamp of the latest commit pushed by Ghostrail on this PR. */
  lastPushAt: string;
  /** Current clock time (ISO-8601), passed in so evaluation is pure and testable. */
  now: string;
  /** Number of automatic fix attempts already executed for this PR. */
  fixAttempts: number;
  /** True if Ghostrail already marked this PR green and alerted the human. */
  alreadyNotifiedGreen: boolean;
}

/**
 * True when a GitHub author login matches any configured automated reviewer
 * entry by exact case-insensitive equality (ignoring an optional `[bot]` suffix).
 */
export function matchesConfiguredReviewer(login: string, reviewers: readonly string[]): boolean {
  const normalized = login.trim().toLowerCase();
  if (normalized.length === 0) return false;
  const base = normalized.replace(/\[bot\]$/, "");
  for (const raw of reviewers) {
    const target = raw.trim().toLowerCase();
    if (target.length === 0) continue;
    const targetBase = target.replace(/\[bot\]$/, "");
    if (normalized === target || (targetBase.length > 0 && base === targetBase)) {
      return true;
    }
  }
  return false;
}

/**
 * True when a CI check run name matches any configured automated reviewer
 * entry (exact match or substring match for composite names like "roborev / review").
 */
function matchesReviewerCheck(checkName: string, reviewers: readonly string[]): boolean {
  const normalized = checkName.trim().toLowerCase();
  if (normalized.length === 0) return false;
  const base = normalized.replace(/\[bot\]$/, "");
  for (const raw of reviewers) {
    const target = raw.trim().toLowerCase();
    if (target.length === 0) continue;
    const targetBase = target.replace(/\[bot\]$/, "");
    if (
      normalized === target ||
      (targetBase.length > 0 && (base === targetBase || normalized.includes(targetBase)))
    ) {
      return true;
    }
  }
  return false;
}

function isAfterTimestamp(createdAt: string, since: string): boolean {
  const createdMs = Date.parse(createdAt);
  const sinceMs = Date.parse(since);
  if (Number.isNaN(createdMs) || Number.isNaN(sinceMs)) return true;
  return createdMs > sinceMs;
}

function isActionableFinding(finding: PrReviewFinding): boolean {
  if (finding.state === "changes_requested") return true;
  if (finding.state === "approved") return false;
  return finding.body.trim().length > 0;
}

/**
 * Pure green-gate PR state evaluator.
 *
 * Transitions a PR through `pending`, `needs_fix`, `escalated`, and `green`
 * using only GitHub check runs and reviews/comments from external reviewers.
 */
export function evaluateGreenGate(input: GreenGateInput): GreenGateDecision {
  if (input.alreadyNotifiedGreen) {
    return { state: "green" };
  }
  if (input.status.state !== "open") {
    return { state: "pending", reason: `PR state is ${input.status.state}` };
  }

  const { config } = input;
  const relevantChecks = config.waitForCi
    ? input.status.checks
    : input.status.checks.filter((check) => matchesReviewerCheck(check.name, config.reviewers));

  const pendingChecks = relevantChecks.filter((check) => check.conclusion === undefined);
  const failingChecks = relevantChecks.filter(
    (check) => check.conclusion !== undefined && !NON_FAILING_CONCLUSIONS.has(check.conclusion),
  );

  const recentFindings =
    config.reviewers.length === 0
      ? []
      : input.reviewerFindings.filter(
          (finding) =>
            isAfterTimestamp(finding.createdAt, input.lastPushAt) &&
            matchesConfiguredReviewer(finding.author, config.reviewers),
        );

  // Keep only the latest state per reviewer if a reviewer later approved,
  // while collecting all actionable findings posted since lastPushAt.
  const latestStateByReviewer = new Map<string, PrReviewFinding["state"]>();
  for (const finding of recentFindings) {
    if (finding.state !== undefined) {
      latestStateByReviewer.set(finding.author.toLowerCase(), finding.state);
    }
  }
  const actionableFindings = recentFindings.filter((finding) => {
    const latest = latestStateByReviewer.get(finding.author.toLowerCase());
    if (latest === "approved" && finding.state !== "changes_requested") {
      return false;
    }
    return isActionableFinding(finding);
  });

  const elapsedMs = Date.parse(input.now) - Date.parse(input.lastPushAt);
  const withinSettleWindow = !Number.isNaN(elapsedMs) && elapsedMs < config.settleWindowMs;

  if (
    relevantChecks.length === 0 &&
    recentFindings.length === 0 &&
    (config.waitForCi || config.reviewers.length > 0) &&
    withinSettleWindow
  ) {
    return {
      state: "pending",
      reason: "waiting for CI and automated reviewer checks within settle window",
    };
  }

  if (pendingChecks.length > 0) {
    const names = pendingChecks.map((c) => c.name).join(", ");
    return { state: "pending", reason: `waiting for check(s): ${names}` };
  }

  if (config.reviewers.length > 0 && withinSettleWindow) {
    for (const reviewer of config.reviewers) {
      const hasCheck = relevantChecks.some((check) => matchesReviewerCheck(check.name, [reviewer]));
      const hasReview = recentFindings.some((finding) =>
        matchesConfiguredReviewer(finding.author, [reviewer]),
      );
      if (!hasCheck && !hasReview) {
        return {
          state: "pending",
          reason: `waiting for automated reviewer ${reviewer} within settle window`,
        };
      }
    }
  }

  if (failingChecks.length > 0 || actionableFindings.length > 0) {
    if (input.fixAttempts >= config.maxFixAttempts) {
      return {
        state: "escalated",
        attempts: input.fixAttempts,
        failingChecks,
        reviewFindings: actionableFindings,
      };
    }
    return {
      state: "needs_fix",
      failingChecks,
      reviewFindings: actionableFindings,
    };
  }

  return { state: "green" };
}

/** Render failing CI checks and automated reviewer findings into `.ghostrail/feedback.md`. */
export function renderGreenGateFeedback(
  failingChecks: readonly CheckRun[],
  reviewFindings: readonly PrReviewFinding[],
): string {
  const sections: string[] = [];

  if (failingChecks.length > 0) {
    const lines = failingChecks.map((check) => {
      const url = check.url === undefined ? "" : ` (${check.url})`;
      return `- ${check.name}: ${check.conclusion ?? check.status}${url}`;
    });
    sections.push(
      `# CI failure to fix\n\nThe following checks failed on this PR:\n\n${lines.join("\n")}\n`,
    );
  }

  if (reviewFindings.length > 0) {
    const blocks = reviewFindings.map(
      (finding) =>
        `> from @${finding.author} at ${finding.createdAt}${finding.state ? ` (${finding.state})` : ""}\n\n${finding.body.trim()}`,
    );
    sections.push(`# Automated PR review findings to address\n\n${blocks.join("\n\n---\n\n")}\n`);
  }

  return sections.join("\n");
}

/** Build the single idempotent ready-for-review summary comment. */
export function renderGreenGateReadyComment(config: ReviewGateConfig): string {
  const parts: string[] = [];
  if (config.waitForCi) parts.push("CI checks");
  if (config.reviewers.length > 0) {
    parts.push(`automated PR review (${config.reviewers.join(", ")})`);
  }
  const summary = parts.length > 0 ? parts.join(" and ") : "automated checks";
  return [
    `All ${summary} are green. This PR is ready for human review and merge.`,
    "",
    GREEN_GATE_READY_MARKER,
    GHOSTRAIL_MARKER,
  ].join("\n");
}

/** Build the single idempotent escalation comment when max fix attempts are reached. */
export function renderGreenGateEscalatedComment(
  attempts: number,
  failingChecks: readonly CheckRun[],
  reviewFindings: readonly PrReviewFinding[],
): string {
  const details: string[] = [];
  if (failingChecks.length > 0) {
    details.push(
      `Remaining failing checks: ${failingChecks.map((c) => `${c.name} (${c.conclusion ?? c.status})`).join(", ")}.`,
    );
  }
  if (reviewFindings.length > 0) {
    const authors = [...new Set(reviewFindings.map((f) => `@${f.author}`))].join(", ");
    details.push(`Remaining automated review findings from: ${authors}.`);
  }
  return [
    `Green-gate auto-fix reached the maximum of ${attempts} attempt(s) and needs human review.`,
    ...(details.length > 0 ? ["", ...details] : []),
    "",
    GREEN_GATE_ESCALATED_MARKER,
    GHOSTRAIL_MARKER,
  ].join("\n");
}

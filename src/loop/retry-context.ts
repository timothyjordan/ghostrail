import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import { formatGateStepOutput } from "../gate/gate.js";
import { redactSecrets } from "../secrets/redact.js";
import type { RunRow } from "../store/events.js";
import type { RetryAttempt, RetryContext, RetryFailedStep } from "./ports.js";
import { failureStreak } from "./retry.js";

/** Where a retry run writes prior-attempt failure context inside the workspace. */
export const RETRY_CONTEXT_PATH = ".ghostrail/retry.md";

/**
 * Extract structured retry context from an item's run history, or undefined
 * when the item has no active failure streak (first attempt or reset after a
 * non-failed run). Prior attempts are ordered oldest first so the agent sees
 * the progression of what already failed.
 */
export function buildRetryContext(rows: readonly RunRow[]): RetryContext | undefined {
  const streak = failureStreak(rows);
  if (streak.length === 0) return undefined;

  const oldestFirst = [...streak].reverse();
  const priorAttempts: RetryAttempt[] = oldestFirst.map((row, index) => {
    const failedGate = row.gate.find((step) => step.exitCode !== 0);
    const failedStep: RetryFailedStep | undefined =
      failedGate === undefined
        ? undefined
        : {
            name: failedGate.name,
            exitCode: failedGate.exitCode,
            ...(failedGate.stdout === undefined ? {} : { stdout: failedGate.stdout }),
            ...(failedGate.stderr === undefined ? {} : { stderr: failedGate.stderr }),
          };
    return {
      attempt: index + 1,
      ...(row.error === undefined ? {} : { error: row.error }),
      ...(row.failureKind === undefined ? {} : { failureKind: row.failureKind }),
      ...(failedStep === undefined ? {} : { failedStep }),
    };
  });

  return {
    attemptNumber: streak.length + 1,
    priorAttempts,
  };
}

/**
 * Render retry context as a markdown section for both `.ghostrail/retry.md`
 * and prompt injection. Redacts any supplied secrets as defense-in-depth.
 */
export function renderRetryContext(context: RetryContext, secrets?: readonly string[]): string {
  const hasSecrets = secrets !== undefined && secrets.length > 0;
  const clean = (text: string) => (hasSecrets ? redactSecrets(text, secrets) : text);

  const lines: string[] = [
    `## Prior attempt failure (attempt ${context.attemptNumber})`,
    "",
    "This item failed on a previous attempt. Diagnose why it failed and fix the root cause instead of repeating the same approach.",
  ];

  for (const prior of context.priorAttempts) {
    lines.push("", `### Attempt ${prior.attempt}`);
    if (prior.error !== undefined && prior.error.trim().length > 0) {
      lines.push(`- Error: ${clean(prior.error.trim())}`);
    }
    if (prior.failedStep !== undefined) {
      lines.push(
        `- Failed gate step: \`${prior.failedStep.name}\` (exit ${prior.failedStep.exitCode})`,
      );
      const output = formatGateStepOutput(prior.failedStep);
      if (output !== undefined) {
        lines.push("", "```", clean(output), "```");
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Write `.ghostrail/retry.md` into the workspace before a retry run so an agent
 * can inspect the full prior failure context. Writes nothing on a first attempt.
 */
export async function writeRetryContext(
  backend: Backend,
  workspace: Workspace,
  context: RetryContext | undefined,
  secrets?: readonly string[],
): Promise<void> {
  if (context === undefined) return;
  await writeWorkspaceFile(
    backend,
    workspace,
    RETRY_CONTEXT_PATH,
    renderRetryContext(context, secrets),
  );
}

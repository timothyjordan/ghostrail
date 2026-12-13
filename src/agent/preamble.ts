export type PassKind = "resolve" | "respond" | "triage" | "learn" | "release";

export interface PreambleOptions {
  passKind: PassKind;
  resultPath: string;
  hasAgentsMd: boolean;
}

/**
 * Build the unattended factory precedence preamble prepended to rendered
 * prompts across every coding-agent connector.
 *
 * Keeps repository coding standards, architecture rules, testing commands, and
 * writing style from AGENTS.md in force, while overriding interactive-only
 * workflow stops (git sync/branch/commit/push/PR and mid-task human approval
 * gates) that would otherwise stall an unattended run.
 *
 * For `release` passes, the git restriction is omitted because the release
 * prompt intentionally commits version bumps and pushes tags.
 */
export function buildUnattendedPreamble(options: PreambleOptions): string {
  const lines: string[] = [
    "Unattended Ghostrail factory run instructions:",
    "- You are running inside an unattended Ghostrail factory run in an isolated git worktree.",
  ];

  if (options.hasAgentsMd) {
    lines.push(
      "- Follow this repository's coding standards, architecture rules, testing commands, and writing style from AGENTS.md.",
    );
  } else {
    lines.push(
      "- Follow this repository's existing coding standards, architecture patterns, and testing commands.",
    );
  }

  if (options.passKind === "release") {
    lines.push(
      "- Override interactive-only approval stops in AGENTS.md: do NOT pause to ask a human for approval on specs, plans, or edits.",
      "- This is an explicit release pass: follow the release prompt's git commit, tag, and push instructions, and include a `Ghostrail-Pass: release` trailer on any commit you create.",
    );
  } else {
    lines.push(
      "- Override interactive-only workflow rules in AGENTS.md: do NOT run `git pull`, create or switch branches, commit, push, open PRs, or pause to ask a human for approval on specs, plans, or edits. Ghostrail owns git, PRs, CI and review waiting, and the human merge gate.",
    );
  }

  lines.push(
    `- When finished, write your structured outcome to \`${options.resultPath}\` as instructed below.`,
  );

  return lines.join("\n");
}

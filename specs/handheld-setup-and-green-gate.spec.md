# Spec: Handheld Setup, Readiness Audit, `reporig` Compatibility, and Green-Gate PR Loop

Source of intent: TJ-2115, TJ-2116. Written before the implementation.

## Problem

An autonomous software factory only delivers value when five pieces work together: an issue tracker, a headless coding agent, clean worktree and source control, CI checks on pull requests, and automated PR review.

Today two gaps undermine that experience:

1. **Setup and readiness gaps (TJ-2115).** `ghostrail init` scaffolds `ghostrail.toml` and prompt files without guiding the operator through all five factory components or checking whether CI, automated PR review, or repo workflow rules (`AGENTS.md` / `reporig`) exist. `ghostrail doctor` validates config, prompts, gate commands, credentials, and auth probes, but does not audit CI presence, automated PR review setup, clean worktree readiness, or `AGENTS.md` / `reporig` presence. New operators finish setup believing they have a working factory, only to discover missing CI checks or unreviewed PRs later.
2. **Interactive rule conflicts and premature human handoff (TJ-2116).** Repositories configured with `reporig` include `AGENTS.md` workflow rules that instruct interactive agents to sync `main`, create branches, commit, push, open PRs, and pause for human approval on specs and plans. During an unattended Ghostrail run, those mid-task stops stall the agent into a noop across every connector (not just Claude Code). Additionally, once Ghostrail opens a PR, it currently hands off to a human immediately (only fixing CI when a human clicks "Fix CI" in the board). Operators want Ghostrail to wait for CI and automated PR reviewer feedback, automatically fix CI and review findings, and only alert or assign the user once both CI and automated PR review are green.

## Goals

1. Make `ghostrail doctor` audit all five factory components plus `AGENTS.md` / `reporig` compatibility, warning clearly when components are missing and pointing to concrete setup guidance.
2. Make `ghostrail init` an opinionated, handheld setup flow that detects existing repo configuration, recommends `reporig` when absent, scaffolds `ghostrail.toml` with sensible defaults, and runs a readiness summary at the end.
3. Respect `AGENTS.md` coding and quality rules while overriding interactive-only workflow stops during unattended runs across all agent connectors.
4. Implement a green-gate PR loop that opens PRs as draft (by default), waits for CI and automated PR reviewer feedback, automatically runs fix iterations up to a bounded cap, and only marks ready and alerts/assigns the human once CI and automated review are green (or escalates cleanly if the cap is reached).
5. Keep Ghostrail unbundled: never bundle, vendor, or host external PR reviewers such as RoboRev inside Ghostrail. Integrate strictly through standard GitHub PR checks, reviews, and comments.

## Public surface

### Config schema additions (`src/config/schema.ts`, `src/config/load.ts`)

```ts
export interface ReviewGateConfig {
  /** Wait for PR CI checks to pass before alerting a human. Defaults to true. */
  waitForCi: boolean;
  /**
   * Automated PR reviewer check names or GitHub bot logins to wait for and
   * address before alerting a human (e.g. ["roborev", "coderabbitai[bot]"]).
   * Empty means CI alone determines green status.
   */
  reviewers: string[];
  /**
   * Maximum automatic CI + automated-review fix iterations per PR before
   * escalating to a human. Defaults to 3.
   */
  maxFixAttempts: number;
  /**
   * Open factory PRs as draft while CI and automated review are pending, then
   * mark ready for review once green. Defaults to true.
   */
  openAsDraftUntilGreen: boolean;
  /**
   * Optional GitHub username to request review from (and/or assign) once the
   * PR reaches green status or escalates.
   */
  notifyAssignee?: string;
  /**
   * Grace window in milliseconds after a push before concluding that no CI or
   * reviewer checks will appear. Defaults to 60_000 (60s).
   */
  settleWindowMs: number;
}
```

Added as an optional `[review]` section on `GhostrailConfig` (`review?: ReviewGateConfig`). Newly scaffolded `code` repos include `[review]` with `open_as_draft_until_green = true` by default; existing repos without a `[review]` section keep their current behavior unchanged until they opt in by adding `[review]`:

```toml
[review]
wait_for_ci = true
reviewers = ["roborev"]
max_fix_attempts = 3
open_as_draft_until_green = true
notify_assignee = "octocat"   # optional
```

### Readiness audit checks (`src/doctor/types.ts`, `src/doctor/checks.ts`, `src/doctor/probes.ts`)

`DoctorCheck` gains an optional `component` tag so `init` and `doctor` can group or summarize readiness across the five factory pillars:

```ts
export type FactoryComponent =
  | "tracker"
  | "agent"
  | "vcs"
  | "ci"
  | "pr-review"
  | "workflow";

export interface DoctorCheck {
  id: string;
  label: string;
  component?: FactoryComponent;
  status: DoctorStatus;
  detail: string;
  fix?: string;
}
```

New check IDs added to `DoctorReport.checks`:

- `component:vcs`: checks `git` availability, repo remote URL, managed checkout / worktree writability, and GitHub auth (`GH_TOKEN` / `GITHUB_TOKEN` or authenticated `gh`).
- `component:ci`: inspects the repo for CI workflow definitions (`.github/workflows/*.yml|yaml`, `.gitlab-ci.yml`, `.circleci/config.yml`, or recent check runs on the default branch).
- `component:pr-review`: checks whether `[review].reviewers` is configured and/or whether a known automated PR reviewer workflow or GitHub App review has been seen on recent PRs.
- `component:agents-md`: checks for `AGENTS.md` and `.agents/reporig.json`, and checks whether `AGENTS.md` contains an unattended-run precedence note.

### Handheld `ghostrail init` (`src/init/wizard.ts`, `src/cli/commands.ts`)

```ts
export interface InitWizardOptions {
  repoPath: string;
  interactive: boolean;
  agentKind?: AgentKind;
  template?: "code" | "content";
  quickDoctor?: boolean;
}

export interface RepoInspection {
  hasAgentsMd: boolean;
  hasReporig: boolean;
  ciProviders: string[];
  detectedReviewers: string[];
  detectedGateCommands: string[];
  availableAgentBinaries: AgentKind[];
}

export async function inspectRepoReadiness(repoPath: string): Promise<RepoInspection>;
```

### Unattended factory precedence preamble (`src/agent/preamble.ts`)

```ts
export interface PreambleOptions {
  passKind: "resolve" | "respond" | "triage" | "release";
  resultPath: string;
  hasAgentsMd: boolean;
}

export function buildUnattendedPreamble(options: PreambleOptions): string;
```

### Green-gate PR evaluator (`src/respond/green-gate.ts`)

```ts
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

export interface PrReviewFinding {
  author: string;
  body: string;
  createdAt: string;
  state?: "changes_requested" | "commented" | "approved";
}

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

export function evaluateGreenGate(input: GreenGateInput): GreenGateDecision;
```

### GitHost additions (`src/publish/githost.ts`)

```ts
export interface GitHost {
  // existing methods unchanged...
  /** List formal PR reviews (state + body + author) for a PR. */
  listPrReviews(prNumber: number): Promise<PrReviewFinding[]>;
  /** Convert a draft PR to ready-for-review. Idempotent if already ready. */
  markPrReady(prNumber: number): Promise<void>;
  /** Request review from one or more GitHub logins on a PR. */
  requestReviewers(prNumber: number, logins: readonly string[]): Promise<void>;
}
```

## Behavior

### Part 1: Readiness audit in `ghostrail doctor` (TJ-2115)

`doctor` evaluates every factory component in a fixed order and prints actionable, concrete guidance whenever a component is missing or misconfigured:

1. **Issue tracker (`tracker`):** Existing config, `credential:linear` (or configured source), and live `probe:linear-auth` checks. Failure here is `fail`.
2. **Coding agent (`agent`):** Checks that the configured `[agent].kind` connector binary (`agent.binary ?? connector.capabilities.defaultBinary`) is executable on `PATH`, checks connector credentials, and runs `connector.buildProbeInvocation` / `classifyProbeResult` (unless `--quick`, which reports `warn`). Missing binary or failed auth probe is `fail`.
3. **Clean worktree and source control (`vcs`):** Checks `git --version`, confirms the repo has a valid `origin` remote and `base_branch`, checks that the managed checkout / worktree parent directory is writable, and checks GitHub token / `gh` auth. Missing `git` or broken remote is `fail`; missing GitHub token is `warn` when `[output].open_pr = false` and `fail` when `[output].open_pr = true`.
4. **CI (`ci`):** Checks for CI workflow files on disk (`.github/workflows/*.yml`, `.github/workflows/*.yaml`, `.gitlab-ci.yml`, `.circleci/config.yml`) and, when not `--quick` and GitHub auth is available, checks whether the repo's default branch has recent check runs.
   - `pass` when CI configuration or active check runs are detected.
   - `warn` (never `fail`) when no CI is detected, with concrete guidance pointing to GitHub Actions starter workflow setup and noting that Ghostrail's local `[gate]` still runs before push, while PR CI is required for green-gate verification.
5. **Automated PR review (`pr-review`):** Checks `[review].reviewers` and inspects `.github/workflows/` (and recent PR review authors when not `--quick`) for automated review bots (such as RoboRev, CodeRabbit, or GitHub Copilot Review).
   - `pass` when `[review].reviewers` is non-empty and a matching workflow or reviewer activity is detected (or explicitly configured).
   - `warn` (never `fail`) when no automated PR reviewer is configured or detected. The `fix` field explains how to connect an external automated PR reviewer (for example, configuring RoboRev or another GitHub review bot and listing its check/login under `[review].reviewers`), explicitly noting that Ghostrail does not bundle external reviewers.
6. **`AGENTS.md` and `reporig` (`workflow`):** Checks for `AGENTS.md` and `.agents/reporig.json` at the repo root.
   - `pass` when `AGENTS.md` is present (and notes when `reporig` is detected).
   - `warn` (never `fail`) when `AGENTS.md` is missing, recommending `reporig` (`npx reporig` or the `reporig` skill) to scaffold repo workflow rules, verification commands, and agent guidance.

Missing optional components (`ci`, `pr-review`, `workflow`) always report `warn`, never `fail`, so `ghostrail doctor` still exits `0` for solo or early-stage repos while making every missing factory pillar visible.

### Part 2: Handheld setup in `ghostrail init` (TJ-2115)

1. **Inspect before prompting.** `ghostrail init` runs `inspectRepoReadiness(repoPath)` to discover available agent CLIs (`claude`, `agy`, `muse`, `codex`), existing `AGENTS.md` / `.agents/reporig.json`, CI workflows, automated review workflows, and `package.json` scripts (`lint`, `typecheck`, `test:unit`, `build`).
2. **Guided component walkthrough (interactive TTY).** When running in an interactive terminal without `--yes` / `--no-interactive`, `init` walks through:
   - Selecting the coding agent connector (pre-selecting an installed binary if found).
   - Confirming the issue tracker configuration (team/project/eligible filter).
   - Confirming worktree-first backend (`local-worktree`, `managed_checkout = true`).
   - Confirming auto-detected `[gate].commands`.
   - Configuring `[review]` (whether to wait for CI, any detected automated reviewers, and optional `notify_assignee`).
   - Reporting `AGENTS.md` / `reporig` status: if absent, print a clear recommendation to run `reporig` to set up repo conventions and verification rules, without blocking `init` or modifying existing `AGENTS.md` files.
3. **Non-interactive mode.** When `--no-interactive`, `--yes`, or non-TTY stdin is detected, `init` skips prompts, applies detected defaults (overridable via `--agent <kind>`), and writes the scaffolded files deterministically.
4. **End-of-init readiness summary.** After writing `ghostrail.toml` and prompt files, `init` runs `runDoctor` (with `--quick` by default during `init` unless `--full-doctor` is passed) and prints a concise checklist of the five factory components with concrete next steps for anything marked `warn` or `fail`.

### Part 3: `AGENTS.md` and `reporig` compatibility (TJ-2116)

1. **Unattended precedence preamble.** For `resolve`, `respond`, and `triage` runs (all non-release passes), `HeadlessAgentRunner` prepends `buildUnattendedPreamble(...)` to the rendered prompt before passing it to any connector (`claude-code`, `antigravity`, `muse`, or `codex`).
2. **What the preamble says:**
   - You are running inside an unattended Ghostrail factory run in an isolated git worktree.
   - Follow this repository's coding standards, architecture rules, testing commands, and writing style from `AGENTS.md`.
   - Override interactive-only workflow rules in `AGENTS.md`: do NOT run `git pull`, create or switch branches, commit, push, open PRs, or pause to ask a human for approval on specs, plans, or edits. Ghostrail owns git, PRs, CI/review waiting, and the human merge gate.
   - When finished, write your structured outcome to `.ghostrail/result.json`.
3. **Release pass exception.** For `passKind === "release"`, the preamble omits the "do not use git" rule because the release prompt intentionally commits version bumps and pushes tags.
4. **Preserving `reporig` fences.** `ghostrail init` never overwrites `AGENTS.md` or `.agents/reporig.json`. If `AGENTS.md` exists without a Ghostrail precedence note, `doctor` suggests adding one (or relying on the automatic runtime preamble, which works even without editing `AGENTS.md`).

### Part 4: Green-gate PR loop (TJ-2116)

When `[review]` is enabled (the default in the MVP template):

1. **Draft until green.** When `open_as_draft_until_green = true`, `Publisher.openPullRequest` opens the PR as a draft so human reviewers are not pinged while CI and automated reviewers are still running.
2. **Polling on `respond` / `watch` ticks.** On each respond pass, for every open factory PR:
   - First check for new human comments and the `"resolve conflicts and merge"` command. Human instructions always take priority over automated loops.
   - If the PR is not yet marked green (`alreadyNotifiedGreen === false`), fetch `PrStatus` (checks) and `listPrReviews` / `listPrComments` from configured `[review].reviewers` after `lastPushAt`, and call `evaluateGreenGate(...)`.
3. **Decision handling:**
   - **`pending`:** Checks or configured automated reviewers have not concluded yet (or `now - lastPushAt < settleWindowMs` and no checks have appeared yet). Do nothing; re-check on the next tick.
   - **`needs_fix`:** One or more CI checks failed (`hasFailingCheck`), OR a configured automated reviewer requested changes or posted new actionable review findings since `lastPushAt`, and `fixAttempts < config.maxFixAttempts`.
     - Ghostrail automatically invokes the respond agent with `.ghostrail/feedback.md` containing the failing CI check names/URLs and the automated reviewer comments (no manual "Fix CI" button click required).
     - After the agent fixes the issue and the local `[gate]` passes, Ghostrail commits and pushes the fix commit to the PR branch, increments `fixAttempts` in the PR's state store, updates `lastPushAt`, and returns the PR to `pending`.
   - **`escalated`:** `needs_fix` with `fixAttempts >= config.maxFixAttempts`.
     - Post a single idempotent escalation comment (tagged with `GHOSTRAIL_MARKER` and `<!-- ghostrail-green-gate:escalated -->`) summarizing the remaining CI or reviewer failures.
     - Request review from / assign `notify_assignee` (if configured) and mark the run row as needing human action.
   - **`green`:** All CI checks concluded with `success` (when `wait_for_ci = true`) AND all configured automated reviewers passed with no unresolved change requests or new findings after `lastPushAt`.
     - If the PR is a draft and `open_as_draft_until_green = true`, call `host.markPrReady(prNumber)`.
     - If `notify_assignee` is configured, call `host.requestReviewers(prNumber, [notify_assignee])`.
     - Post a single idempotent summary comment (tagged with `GHOSTRAIL_MARKER` and `<!-- ghostrail-green-gate:ready -->`) stating that CI and automated review are green and the PR is ready for human review and merge.
     - Record `alreadyNotifiedGreen = true` so subsequent ticks do not re-alert the user.
4. **Preventing self-loops.** Automated reviewer logins listed in `[review].reviewers` are treated as automated-review inputs by the green-gate loop and are NOT treated as human comments in the human-comment filter, avoiding duplicate triggers.
5. **External reviewer boundary.** Ghostrail never installs, executes, or bundles RoboRev or any other PR reviewer binary. It only observes GitHub check runs, PR reviews, and PR comments produced by whatever external reviewer the repository has enabled.

## Unaffected

- `auto_merge` remains `false` by default; Ghostrail never merges a PR without an explicit human action or `"resolve conflicts and merge"` comment.
- Existing `doctor` flags (`--quick`, `--json`, `-c`, `-C`) and exit code contract (`0` when no `fail`, `1` otherwise) are unchanged.
- Existing `specs/headless-hostile-rules.spec.md` (`classifyClaudeMdSections`) remains intact for `ghostrail claude-setup`.
- Existing manual `CiFixQueueStore` ("Fix CI" button in the board) continues to work for repos with `[review].wait_for_ci = false` or after an escalation.

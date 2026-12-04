# Implementation Plan: Handheld Setup, Readiness Audit, `reporig` Compatibility, and Green-Gate PR Loop

**Spec:** `specs/handheld-setup-and-green-gate.spec.md`
**Linear:** `TJ-2115`, `TJ-2116`
**Goal:** Deliver an opinionated handheld setup and five-component readiness audit (`init` + `doctor`), connector-agnostic `AGENTS.md` / `reporig` compatibility, and an automated green-gate PR loop that fixes CI and automated PR review findings before alerting the human.

## Architecture overview

- `src/config/schema.ts` & `src/config/load.ts`: Add `[review]` (`ReviewGateConfig`) with safe defaults.
- `src/agent/preamble.ts`: Pure builder for the unattended-factory precedence preamble, wired into `HeadlessAgentRunner`.
- `src/doctor/`: Add `component` tags and new checks/probes for `vcs`, `ci`, `pr-review`, and `agents-md` (`reporig`).
- `src/init/inspect.ts` & `src/init/wizard.ts`: Repo readiness inspection and interactive/non-interactive handheld setup flow ending with a readiness summary.
- `src/publish/githost.ts` & `src/publish/github.ts`: Add `listPrReviews`, `markPrReady`, and `requestReviewers`.
- `src/respond/green-gate.ts` & `src/respond/green-gate-store.ts`: Pure green-gate state machine and per-PR attempt/notification persistence, integrated into `src/respond/respond.ts`.

## Tasks

### Task 1: Add `[review]` config schema and loader support

**Files:**
- Modify: `src/config/schema.ts`
- Modify: `src/config/load.ts`
- Test: `tests/config/load.test.ts`

**Steps:**
1. Add `ReviewGateConfig` and `DEFAULT_REVIEW_GATE` to `src/config/schema.ts`.
2. Parse and validate `[review]` in `src/config/load.ts` (`wait_for_ci`, `reviewers`, `max_fix_attempts` positive integer, `open_as_draft_until_green`, `notify_assignee`, `settle_window` duration).
3. Add unit tests for default values, explicit values, and invalid `max_fix_attempts` / `reviewers` errors.

### Task 2: Implement unattended factory precedence preamble (`AGENTS.md` / `reporig`)

**Files:**
- Create: `src/agent/preamble.ts`
- Modify: `src/agent/runner.ts` (prepend preamble for `resolve`, `respond`, `triage`; omit git prohibition for `release`)
- Test: `tests/agent/preamble.test.ts`

**Steps:**
1. Implement `buildUnattendedPreamble(options)` as a pure function returning concise, plain-English precedence rules.
2. Wire it into `HeadlessAgentRunner.run` so every connector (`claude-code`, `antigravity`, `muse`, `codex`) automatically respects `AGENTS.md` quality rules while overriding interactive human-approval and git-workflow stops.
3. Add unit tests verifying preamble output for each `passKind` (`resolve`, `respond`, `triage`, `release`) and confirming `.ghostrail/result.json` is referenced.

### Task 3: Extend `ghostrail doctor` with five-component readiness audit

**Files:**
- Modify: `src/doctor/types.ts`
- Modify: `src/doctor/checks.ts`
- Modify: `src/doctor/probes.ts`
- Modify: `src/doctor/run.ts`
- Modify: `src/doctor/report.ts`
- Test: `tests/doctor/checks.test.ts`
- Test: `tests/doctor/run.test.ts`

**Steps:**
1. Add `FactoryComponent` and optional `component` field to `DoctorCheck`.
2. Add pure check functions in `src/doctor/checks.ts` for:
   - `checkVcs` (`component:vcs`)
   - `checkCi` (`component:ci`, `warn` with starter workflow guidance when missing)
   - `checkPrReview` (`component:pr-review`, `warn` with external reviewer setup guidance when missing, never bundling external reviewers)
   - `checkAgentsMd` (`component:agents-md`, `warn` recommending `reporig` when `AGENTS.md` is missing)
3. Add read-only probes in `src/doctor/probes.ts` for CI workflow files, `.agents/reporig.json`, `AGENTS.md`, and optional `gh` check-run / review-bot detection (skipped under `--quick`).
4. Wire the checks into `runDoctor` in fixed order and verify `warn` statuses never cause exit code `1`.
5. Add unit tests for all pass/warn/fail branches and `--quick` / `--json` compatibility.

### Task 4: Build handheld `ghostrail init` setup flow

**Files:**
- Create: `src/init/inspect.ts`
- Create: `src/init/wizard.ts`
- Modify: `templates/code/ghostrail.toml` (include worktree-first default and `[review]` section)
- Modify: `src/cli/commands.ts` (`cmdInit`)
- Test: `tests/init/inspect.test.ts`
- Test: `tests/init/wizard.test.ts`

**Steps:**
1. Implement `inspectRepoReadiness(repoPath)` to detect installed agent CLIs, `AGENTS.md`, `.agents/reporig.json`, CI files, known review workflows, and `package.json` scripts.
2. Implement `runInitWizard` supporting both interactive TTY prompts and deterministic `--yes` / `--no-interactive` / `--agent <kind>` flags.
3. Recommend `reporig` when `AGENTS.md` or `.agents/reporig.json` is absent, without modifying or overwriting existing `AGENTS.md` files.
4. Run quick `runDoctor` at the end of `cmdInit` and print the five-component readiness summary with concrete next steps.
5. Add unit tests for repo inspection, non-interactive scaffolding, `reporig` preservation, and end-of-init summary output.

### Task 5: Extend `GitHost` for PR reviews, draft promotion, and reviewer assignment

**Files:**
- Modify: `src/publish/githost.ts`
- Modify: `src/publish/github.ts`
- Modify: `src/publish/publisher.ts` (respect `[review].open_as_draft_until_green` when opening PRs)
- Test: `tests/publish/github.test.ts`

**Steps:**
1. Add `PrReviewFinding`, `listPrReviews`, `markPrReady`, and `requestReviewers` to `GitHost`.
2. Implement them in `GitHubHost` via `gh api` / `gh pr ready` / `gh pr edit --add-reviewer`.
3. Update `Publisher.openPullRequest` so PRs open as draft when `openAsDraftUntilGreen` is enabled.
4. Add unit tests with stubbed `gh` outputs covering draft promotion, reviewer listing, and idempotency.

### Task 6: Implement green-gate PR state machine and wire into `respond`

**Files:**
- Create: `src/respond/green-gate.ts`
- Create: `src/respond/green-gate-store.ts`
- Modify: `src/respond/respond.ts`
- Modify: `src/respond/authors.ts` (keep configured `[review].reviewers` separate from human comments to prevent double triggers)
- Modify: `src/store/events.ts` (`needsAction` treats `green` / `escalated` accurately)
- Test: `tests/respond/green-gate.test.ts`
- Test: `tests/respond/respond.test.ts`

**Steps:**
1. Implement pure `evaluateGreenGate(input)` covering `pending` (in-progress checks, settle window), `needs_fix` (CI failure or automated reviewer findings under attempt cap), `escalated` (cap reached), and `green` (CI + automated reviewers clean).
2. Implement `FileGreenGateStore` / `MemoryGreenGateStore` tracking `fixAttempts`, `lastPushAt`, and `notifiedGreen` / `notifiedEscalated` per PR number (same safe chained-write pattern as `FileCiFixQueueStore`).
3. Integrate `evaluateGreenGate` into `src/respond/respond.ts`:
   - Human comments and `"resolve conflicts and merge"` remain highest priority.
   - `needs_fix` renders failing checks + automated reviewer findings into `.ghostrail/feedback.md`, runs the respond agent, runs `[gate]`, commits/pushes, and increments `fixAttempts`.
   - `green` calls `markPrReady`, `requestReviewers` (when `notifyAssignee` is set), and posts a single idempotent ready comment.
   - `escalated` posts a single idempotent escalation comment and requests human attention.
4. Add comprehensive unit tests for every state transition, cap enforcement, settle window, idempotent notification markers, and human-comment priority.

## Verification

Run all local checks before committing each task and before opening a PR:

```bash
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:e2e
pnpm build
```

# Implementation Plan: GitHub Issues Self-Hosting Safety (TJ-2304)

Spec: `specs/github-issues-self-hosting.spec.md`
Linear issue: TJ-2304

## Task 1: Auto-close GitHub Issues in `prBody` and wire `repoSlug`

1. In `src/publish/githost.ts`:
   - Export `PrBodyOptions` (`{ repoSlug?: string }`).
   - Add a pure helper that detects canonical `GH-<N>` IDs (`/^GH-([1-9]\d*)$/`), inspects `item.url` for a GitHub issue path (`/<owner>/<repo>/issues/<N>`), and returns `Closes #<N>` (same repo or no URL), `Closes <owner>/<repo>#<N>` (cross repo or unknown `repoSlug`), or `undefined` (non-`GH-<N>` ID or non-GitHub / mismatched URL).
   - Update `prBody(item, summary, testPlan, options?)` to append the closing line in the footer immediately after `item.url` (or after `Factory run for <id>.` when no URL is present), before the blank line and `<!-- ghostrail -->`.
2. Re-export `PrBodyOptions` from `src/publish/index.ts`.
3. Update `PublisherOptions` and `GitHubPublisher.openPullRequest` in `src/publish/github-publisher.ts` to accept optional `repoSlug?: string` and pass it to `prBody`.
4. Update `buildLoopDeps` in `src/factory/build.ts` to forward `ctx.repoSlug` into `GitHubPublisher`.
5. Update and add tests in `test/publish/pure.test.ts`, `test/publish/prBody.property.test.ts`, `test/publish/github-publisher.test.ts`, and `test/factory/build.test.ts`.
6. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 2: Prevent single-account re-run loops in `GitHubIssuesSource.reassignToHuman()`

1. In `src/source/github.ts`:
   - Update `GitHubIssuesSource.reassignToHuman(item)` to compare `target` and `viewer` case-insensitively (`hasDistinctHuman`).
   - Preserve the existing multi-account path unchanged when `hasDistinctHuman` is true (remove `viewer`, add `target`, remove `inProgressLabel` if configured).
   - When `hasDistinctHuman` is false:
     - If the queue targets `viewer` (`eligible.assignee === "me"` or `eligible.assignee` matches `viewer` case-insensitively), remove `viewer` and `inProgressLabel` only (keep eligible labels).
     - Otherwise, inspect `ownership` (reusing the ownership response if already fetched, or calling `viewIssueOwnership(issueNumber)`).
     - Find `presentQueueLabels` matching `eligible.labels` case-insensitively against `ownership.labels`.
     - If `presentQueueLabels.length > 0`: remove `viewer`, remove `inProgressLabel` (if set), and remove `presentQueueLabels` (deduped case-insensitively).
     - Else if `eligible.assignee === "unassigned"` or `eligible.assignee === "none"` (epic sub-issues or unlabeled unassigned queues): keep `viewer` assigned (adding `viewer` only if absent from `ownership.assignees`), remove `inProgressLabel` if set, and skip `gh issue edit` if no edit flags remain.
     - Else: remove `viewer` and `inProgressLabel` (if set).
2. Add unit tests in `test/source/github.test.ts`, `test/source/github-triage-dependencies.test.ts`, and `test/factory/build.test.ts` covering `blocked`, `noop`, give-up, and `flagOutOfScopeDependency` handback in single-account top-level, single-account epic sub-issue, `assignee = "me"`, and multi-account setups.
3. Update `test/source/conformance.ts` to verify an unowned item handed back via `reassignToHuman` no longer appears in `listEligible()`.
4. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 3: Exclude `in_progress_label` issues in `GitHubIssuesSource.listEligible()`

1. In `src/source/github.ts`:
   - Add a case-insensitive `hasInProgressLabel(labels)` helper and use it in `claim()`.
   - In `listEligible()`, skip top-level issues carrying `inProgressLabel` before adding to `workable`, checking `maxItems`, or fetching sub-issues/blockers so pagination continues without starving unstarted items.
   - In `buildDependencyRoot()`, skip epic sub-issues carrying `inProgressLabel` before fetching `/dependencies/blocked_by`, and return `undefined` when `children.length === 0` so an epic with only in-progress sub-issues is never returned as workable.
2. Add unit and conformance tests in `test/source/github.test.ts`, `test/source/github-triage-dependencies.test.ts`, and `test/source/conformance.ts` covering `inProgressLabel` filtering under `assignee = "me"`, omitted `assignee`, `maxItems` starvation, pagination, and epic sub-issues.
3. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 4: Update documentation and run full verification

1. Update `docs/setup.md` and `docs/config.md` to document GitHub PR auto-close footers, single-account handback behavior (including epic sub-issues and re-enqueuing), and `in_progress_label` filtering during `listEligible()`.
2. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:e2e`.
3. Commit documentation updates atomically, push `feat/tj-2304-github-issues-self-hosting`, open a PR referencing `TJ-2304`, move `TJ-2304` to `In Review`, monitor CI and roborev, fix any findings, and wait for explicit user approval before merging.

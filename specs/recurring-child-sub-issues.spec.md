# Spec: Per-cycle child sub-issues for recurring items (TJ-2373)

Source of intent: TJ-2373 and the production incident on `aistacks-freshness` (Ghostrail `0.30.0` with Linear + GitHub PR workflow automations).

## Problem

Today a recurring issue (`#daily`, `#weekly`, `#monthly`, `#every-*`) reuses one permanent issue ID for every cycle. Ghostrail opens each cycle's PR referencing that permanent ID in the branch name, commit trailer (`Ghostrail-Item`), PR title, and PR body (`Factory run for TJ-2312`), then comments `<!-- ghostrail:recur next=... -->` and resets the issue to `Todo` and unassigned.

When Linear's standard GitHub workflow automations (`Todo -> In Progress -> Done`) are enabled:

1. Linear attaches the PR to `TJ-2312` and auto-assigns `TJ-2312` back to the PR author.
2. Promoting the PR from Draft to Ready for Review moves `TJ-2312` to `In Progress`.
3. Merging the PR moves `TJ-2312` to `Done`, breaking all future cycles until a human manually resets it to `Todo` and unassigned.

Operators should not have to disable Linear's GitHub PR workflow automations, which are valuable for normal 1:1 issues.

## Harness Terms of Service

This feature changes only tracker issue orchestration (Linear and GitHub Issues) and git branch/PR metadata inside the loop engine. It does not change how Ghostrail invokes, authenticates, scales, or orchestrates coding agent harnesses, so no additional harness TOS constraints apply.

## Behavior

### Parent schedule issue vs cycle child sub-issue

When a `Source` implements sub-issue operations (`listSubIssues` and `createSubIssue`), any eligible recurring issue (an issue whose title or description matches `parseRecurrence`) is treated as a long-lived **parent schedule issue**, and each due cycle runs against a dedicated **child sub-issue**:

- **Parent stays clean and never gets PR-linked.**
  - The parent holds the recurrence hashtag, standing instructions/description, human nomination comments, and `<!-- ghostrail:recur next=... -->` comments.
  - No git branch, commit trailer (`Ghostrail-Item`), PR title, PR body, or agent prompt `{{id}}` references the raw parent issue ID.
  - After a `done` outcome, Ghostrail posts the `<!-- ghostrail:recur next=... -->` comment on the parent (noting the cycle child ID) and resets the parent via `source.reset(parent)` so it returns to `reset_state` (for example `Todo`) and unassigned.

- **Eager, idempotent child creation at claim time.**
  - After claiming the parent (locking it against concurrent ticks), Ghostrail resolves the cycle child before provisioning the workspace or running the agent.
  - Cycle key: `"initial"` on the first cycle (before any trusted `<!-- ghostrail:recur next=... -->` marker exists on the parent) and `cycleTag(scheduledAt)` (`YYYYMMDD-HHMM`) on every subsequent cycle. Because `lastScheduledAt` only advances on a `done` outcome, the cycle key is stable across retries and crashes, even across UTC midnight.
  - Idempotency: Ghostrail calls `source.listSubIssues(parent)` and reuses any existing child whose description carries `<!-- ghostrail:cycle key=<cycleKey> -->`. Only when no matching child exists does it call `source.createSubIssue(parent, spec)`.
  - Recurrence tag stripping: `stripRecurrenceTags` removes all valid recurrence hashtags (`#daily`, `#weekly`, `#monthly`, `#every-<n><h|d|w>`) from both the child's title and description so `parseRecurrence(issueText(child))` is always `undefined`. If stripping leaves an empty title, the child title falls back to `"Recurring task"`.
  - Child title and description: The child title appends the UTC run date (`<stripped title> (YYYY-MM-DD)`). The child description carries the parent's recurrence-stripped description (when non-empty) followed by the hidden marker `<!-- ghostrail:cycle key=<cycleKey> -->`.
  - Linear project inheritance: When `LinearSource` observes a `project.id` on the parent root in `ELIGIBLE_ISSUES_QUERY`, `createSubIssue` forwards `projectId` in `IssueCreateInput` so the cycle child appears in the same Linear project.

- **Branch naming, publishing, and `respond`.**
  - The workspace is provisioned on `branchName(prefix, child.id, child.title)` with no extra cycle suffix, because each cycle has its own unique child ID.
  - Commits (`Ghostrail-Item`), PR title, PR body (`Factory run for <child.id>` and `Closes #<n>` on GitHub Issues) all reference the child sub-issue ID.
  - `ghostrail respond` derives the tracker issue ID from `pr.headBranch` via `extractIssueId`, so it automatically reads and replies on the PR and the **child** sub-issue, never the standing parent thread.

- **Parent context for the agent.**
  - The agent receives the child item (`id: child.id`, `title: child.title`, `url: child.url`) with the parent's current recurrence-stripped description (without the hidden cycle marker), so edits to the standing parent description always reach the agent.
  - `.ghostrail/comments.md` stages the parent's comment thread (preserving human nominations left on the standing parent issue). When an existing child is reused on a retry, any comments on the child are appended after the parent's comments so the agent also sees prior cycle comments.

- **Outcome routing and run history.**
  - `done`: Open PR against `child` (when `output.openPr` is true), post the recurrence marker comment on `parent`, and call `source.reset(parent)`. Do not reset `child`; tracker PR automation owns `child` through merge.
  - `failed` (agent failure, red gate, `PathGuardrailError`, or unexpected error after child resolution): Post the failure comment on `child` (keeping the parent thread clean) and call `source.reset(parent)` so the next tick retries the cycle and reuses the same `child` and branch. If an error occurs before child resolution, fall back to resetting `parent`.
  - `blocked`: Post the agent's questions on `child`, call `source.reassignToHuman(child)`, post a brief pointer comment on `parent`, and call `source.reassignToHuman(parent)` without resetting or advancing the schedule (matching `specs/recurring-issues.spec.md`).
  - `noop`: Post the noop comment on `child`, call `source.reassignToHuman(child)`, post a brief pointer comment on `parent`, and call `source.reassignToHuman(parent)` without resetting or advancing the schedule.
  - Run store and retry backoff: `claimed` and `outcome` events continue keying `itemId` to `parent.id` so `decideRetry`, `buildRetryContext`, and `giveUp` track consecutive failures on the recurring item across ticks. `provisioned` and `pr_opened` record the child branch and PR URL.

### Epic-dependency non-interference and double-pick prevention

- **Recurring parents are not epics.**
  - In `resolveEpicDependencies` (`src/source/dependencies.ts`), a root whose title or description matches `parseRecurrence` is evaluated directly as a workable item on its own blockers even when it has children; its children are never expanded into the eligible list.
  - In `GitHubIssuesSource.listEligible` / `buildDependencyRoot` (`src/source/github.ts`), a recurring issue skips the `subIssuesTotal > 0` epic expansion branch and is evaluated on its own blockers only.
  - This preserves the TJ-1689 guarantee that a new cycle can run even while an older cycle's child issue and PR remain open.
- **Cycle children are never double-picked.**
  - Any top-level candidate carrying `<!-- ghostrail:cycle key=... -->` in its description is excluded from eligibility in `resolveEpicDependencies`, `GitHubIssuesSource.listEligible`, and `filterDue`. Even when `eligible.labels` is empty, a spawned cycle child cannot be picked up separately on a later tick.

### Fallback and scale limits

- `Source` exposes `listSubIssues?` and `createSubIssue?` as optional methods (`TriageSource` keeps them required).
- When a `Source` implementation omits either method, `runTick` falls back to the existing single-issue recurrence behavior (same item ID, `cycleTag` branch suffix on Cycle 2+, comments/reset directly on the recurring item).
- `LinearSource.listSubIssues` paginates `IssueChildren` across `pageInfo.endCursor` so recurring parents with more than 100 historical children still find the current cycle's child idempotently.
- On GitHub Issues, if attaching a newly created sub-issue fails with a sub-issue cap error (HTTP 422), `GitHubIssuesSource.createSubIssue` detaches the oldest closed factory cycle child (keeping the closed issue and its PR history intact) and retries attach once.
- If `createSubIssue` still fails with a typed `SubIssueLimitError` (for example, GitHub's 100-sub-issue cap when no closed cycle child can be detached), `resolveOrCreateCycleChild` logs a warning and falls back to the single-issue cycle-tagged branch for that cycle instead of failing every tick. All other errors (5xx, timeouts, rate limits) reset and retry normally so transient failures never publish a PR against the standing parent.

## Unaffected

- Non-recurring issues (plain items and non-recurring epics with `blocks` dependencies): completely unchanged.
- `ghostrail triage` and `src/triage/apply.ts`: unchanged; `TriageSource` still requires `listSubIssues` and `createSubIssue`.
- `src/respond/respond.ts`: no code changes required; branch-based `extractIssueId` naturally targets the cycle child sub-issue.
- Config schema and `ghostrail.toml`: no new config keys required.

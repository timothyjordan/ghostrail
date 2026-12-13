# Spec: GitHub Issues parity (TJ-2302)

Source of intent: TJ-2302 ("GitHub Issues parity: triage, epic dependencies, in-progress label, and source-aware doctor"). Written before implementation to serve as a black-box verification oracle.

## Problem

Ghostrail ships `GitHubIssuesSource` (`[source].kind = "github-issues"`) for the fix loop and `respond`, but four gaps remain compared to Linear:

1. `ghostrail triage` rejects non-Linear sources in `buildTriageDeps` and requires `LINEAR_API_KEY` unconditionally in `cmdTriage`.
2. `GitHubIssuesSource.listEligible` ignores GitHub sub-issues and `blocked_by` dependencies, so epics and ordered triage sub-issues do not work on GitHub Issues.
3. `GitHubIssuesSource` already supports `inProgressLabel` and `humanAssignee` in its constructor options, but `[source]` config does not expose or wire them from `ghostrail.toml`.
4. `ghostrail doctor` unconditionally checks `LINEAR_API_KEY` and runs `probe:linear-auth` even when `[source].kind = "github-issues"`, treats a missing GitHub token as a warning rather than a failure, and does not run a live GitHub issues query probe.

## Behavior

### 1. `[source]` configuration for GitHub Issues

Add two optional string keys to `[source]` in `ghostrail.toml` (and layered overrides):

- `in_progress_label` (`SourceConfig.inProgressLabel`): optional label name added on `claim` and removed on `reset`, `reassignToHuman`, and `markDecomposed` for `github-issues` (ignored by `linear`). Must be a non-empty string if present.
- `human_assignee` (`SourceConfig.humanAssignee`): optional GitHub login assigned when `github-issues` hands a blocked or out-of-scope item back to a human (ignored by `linear`). When omitted, `buildSource` and `buildTriageDeps` fall back to `[review].notify_assignee` if configured, and `GitHubIssuesSource.reassignToHuman` continues falling back to a prior human assignee or the issue author.

`in_progress_state` and `reset_state` remain Linear-only.

### 2. `ghostrail triage` with GitHub Issues

`GitHubIssuesSource` implements `TriageSource`:

- `listSubIssues(parent)`: calls `GET /repos/{owner}/{repo}/issues/{parentNumber}/sub_issues` (paginated, filtering out pull requests, untrusted `author_association` entries, and cross-repository sub-issues) and returns each same-repo child as a `WorkItem` (`GH-<number>`). Caches issue database `id` values by issue number so subsequent `linkBlockedBy` calls avoid extra lookups.
- `createSubIssue(parent, spec)`: creates a new issue via `POST /repos/{owner}/{repo}/issues` (with `title` and optional `body`), reads its numeric database `id` and `number`, and attaches it to `parent` via `POST /repos/{owner}/{repo}/issues/{parentNumber}/sub_issues` with `{"sub_issue_id": childId}`. If the attach call fails, performs best-effort cleanup by closing the newly created issue (`state=closed`, `state_reason=not_planned`) before rethrowing so retries do not accumulate open orphans. Returns the created `WorkItem` (`GH-<number>`).
- `linkBlockedBy(blocked, blocker)`: resolves the numeric database `id` of `blocker` (from cache or `GET /repos/{owner}/{repo}/issues/{blockerNumber}`) and calls `POST /repos/{owner}/{repo}/issues/{blockedNumber}/dependencies/blocked_by` with `{"issue_id": blockerId}`. Duplicate-relation responses (e.g. HTTP 422 "already exists" / "duplicate") are handled idempotently by `applyTriagePlan` or by `linkBlockedBy`.
- `markDecomposed(parent)`: removes the authenticated viewer from `parent`'s assignees, removes `inProgressLabel` if configured, and when the source is configured with `removeLabelsOnDecompose` (for label-based triage queues where `triage.eligible.assignee !== "me"`), removes those triage queue labels so the decomposed parent leaves the triage queue instead of being re-triaged on later ticks.

Wiring:

- `buildTriageDeps` accepts both `linear` and `github-issues`. For `github-issues`, it constructs a `GitHubIssuesSource` scoped to `config.source.repo ?? ctx.repoSlug` with `eligible: config.triage.eligible`, `inProgressLabel: config.source.inProgressLabel`, `humanAssignee: config.source.humanAssignee ?? config.review?.notifyAssignee`, `maxItems: config.guardrails.maxItemsPerRun`, and `removeLabelsOnDecompose: config.triage.eligible.labels` when `config.triage.eligible.assignee !== "me"`.
- `cmdTriage` only requires `LINEAR_API_KEY` when `config.source.kind === "linear"`, and passes `repoSlug` (from `resolveRepoSlug`) into `buildTriageDeps`.

### 3. Epic and sub-issue dependency graph for GitHub Issues

`GitHubIssuesSource.listEligible()` mirrors `specs/epic-dependencies.spec.md` using GitHub's native sub-issues and `blocked_by` dependencies and reuses `resolveEpicDependencies` from `src/source/dependencies.ts`:

- Scope: an issue is in the factory's scope when it carries every label in `eligible.labels`, or its parent issue does. When `eligible.labels` is empty, every blocker is vacuously in scope and no out-of-scope escalation occurs.
- Root discovery continues querying `GET /repos/{owner}/{repo}/issues` with the configured `state`, `labels`, and `assignee`, skipping pull requests and untrusted `author_association` entries (`OWNER`, `MEMBER`, `COLLABORATOR`).
- **Epics:** When a root issue reports sub-issues (`sub_issues_summary.total > 0`), `listEligible` fetches `GET /repos/{owner}/{repo}/issues/{number}/sub_issues` (skipping PRs and untrusted authors). A root with one or more trusted sub-issues is treated as an epic: the epic itself is never returned as workable, and each open child matching `eligible.state` and `eligible.assignee` (client-side) becomes a candidate inheriting the epic's scope.
- **Dependencies:** For every candidate (a root with no children, or an eligible epic child), when `issue_dependencies_summary` reports active blockers (`blocked_by > 0`, or `total_blocked_by > 0` when `blocked_by` is absent), fetch `GET /repos/{owner}/{repo}/issues/{number}/dependencies/blocked_by`.
  - A blocker is `done` when its `state` is `"closed"`.
  - A blocker from another repository (detected from `repository_url` or `html_url`) is always treated as out of scope while open, named as `owner/repo#<number>`, and never triggers a local-repo `/parent` lookup.
  - A same-repo blocker is `inScope` when its own labels contain all `eligible.labels`, or (if `parent_issue_url` is present and own labels do not match) its parent issue fetched via `GET /repos/{owner}/{repo}/issues/{blockerNumber}/parent` carries all `eligible.labels`.
  - If `GET .../dependencies/blocked_by` returns HTTP 404 or 410 (for example, on an enterprise server without issue dependencies enabled), treat the issue as having no blockers rather than crashing the tick, and emit a warning once.
- **Routing:**
  - Candidate with no open blockers: returned in `listEligible()`, up to `maxItems`.
  - Candidate with only open in-scope blockers: withheld quietly this tick.
  - Candidate with at least one open out-of-scope blocker: not returned; `listEligible()` checks existing comments and skips escalation if ghostrail already posted a marked out-of-scope notice for that blocker, otherwise calls `claim`, `comment` naming the out-of-scope blocker (`GH-<number>` or `owner/repo#<number>`), and `reassignToHuman` (only if `claim` succeeded).

### 4. Source-aware `ghostrail doctor`

When `options.config.ok` is true and `options.config.value.source.kind === "github-issues"`:

- `credential:linear` and `probe:linear-auth` are omitted from `DoctorReport.checks`.
- `credential:github` passes on `local-worktree` when `GH_TOKEN` or `GITHUB_TOKEN` is set or host `gh auth status` succeeds, warns on `container` or under `--quick` when neither env var is set, and fails when neither env var nor host `gh` auth is available (because GitHub is required as the active issue tracker; see `specs/github-cli-host-auth.spec.md`).
- `probe:github-auth` is included in place of `probe:linear-auth`:
  - `not-run` (`warn`) when a GitHub token env var is blank or when neither a GitHub token env var nor host `gh` auth is available.
  - `skipped` (`warn`) when `--quick` is set (and no token env var is blank).
  - Otherwise runs `probeGitHubAuth`: executes the real GitHub issues query (`gh api` against `repos/{repoPath}/issues` with `per_page=1` and the configured `eligible` filter, resolving viewer login first when `eligible.assignee === "me"`), using `GH_TOKEN` / `GITHUB_TOKEN` or the host `gh auth login` session.
  - Returns `pass` on success, `fail` with auth-refresh fix on HTTP 401 / auth failure, and `fail` with the error message on HTTP 403/404 or other transport/API failures.
  - Never includes any token value in check output.

When `options.config` failed to parse or `options.config.value.source.kind === "linear"`, `doctor` preserves its existing Linear checks and check ordering unchanged.

## Verification

- Unit tests in `test/config/` for `source.in_progress_label` and `source.human_assignee` parsing, validation, and layered overrides.
- Unit tests in `test/factory/` for `buildSource` and `buildTriageDeps` wiring `github-issues` options and triage support.
- Unit tests in `test/source/github.test.ts` covering `TriageSource` methods (`listSubIssues`, `createSubIssue`, `linkBlockedBy`, `markDecomposed`), epic discovery, in-scope and out-of-scope `blocked_by` gating, parent-scope lookup, untrusted sub-issue filtering, and graceful fallback when dependency endpoints are unavailable.
- Unit tests in `test/doctor/` covering `checkGithubCredential` with `required`, `checkGithubProbe`, `probeGitHubAuth`, and `runDoctor` check lists for both `linear` and `github-issues`.
- CLI test for `cmdTriage` succeeding without `LINEAR_API_KEY` when configured with `github-issues`.
- Full repo verification: `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`.

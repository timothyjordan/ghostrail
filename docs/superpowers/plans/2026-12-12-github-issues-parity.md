# Implementation Plan: GitHub Issues Parity (TJ-2302)

Spec: `specs/github-issues-parity.spec.md`
Linear issue: TJ-2302

## Task 1: Expose and wire GitHub source config options

1. Update `SourceConfig` in `src/config/schema.ts` to add optional `inProgressLabel?: string` and `humanAssignee?: string`.
2. Update `validateSource` in `src/config/load.ts` to parse `in_progress_label` and `human_assignee` as optional non-empty strings.
3. Update `buildSource` in `src/factory/build.ts` to forward `inProgressLabel` and `humanAssignee` (falling back to `config.review?.notifyAssignee`) to `GitHubIssuesSource`.
4. Add unit tests in `test/config/` and `test/factory/` verifying parsing, validation errors, layered overrides, and `buildSource` wiring.
5. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 2: Implement `TriageSource` and epic/dependency gating on `GitHubIssuesSource`

1. Extend `GitHubIssueNode` and `parseGitHubApiIssuesPage` in `src/source/github.ts` to preserve numeric database `id`, `state`, `subIssuesTotal` (from `sub_issues_summary.total`), `blockedByCount` (from `issue_dependencies_summary.blocked_by`), and `parentIssueUrl` (`parent_issue_url`), and cache database IDs by issue number.
2. Implement `TriageSource` on `GitHubIssuesSource`:
   - `listSubIssues(parent)`: paginated `GET repos/{repoPath}/issues/{number}/sub_issues`, skipping PRs and untrusted `author_association`.
   - `createSubIssue(parent, spec)`: `POST repos/{repoPath}/issues` then `POST repos/{repoPath}/issues/{parentNumber}/sub_issues` with `sub_issue_id`.
   - `linkBlockedBy(blocked, blocker)`: resolve blocker database `id` (from cache or `GET repos/{repoPath}/issues/{blockerNumber}`), then `POST repos/{repoPath}/issues/{blockedNumber}/dependencies/blocked_by` with `issue_id`.
   - `markDecomposed(parent)`: remove bot assignee, remove `inProgressLabel` if set, and when constructed with `removeLabelsOnDecompose`, remove those triage queue labels so label-based triage queues do not re-triage the parent.
3. Add epic and `blocked_by` dependency resolution to `GitHubIssuesSource.listEligible()`:
   - Reuse `resolveEpicDependencies` from `src/source/dependencies.ts` (making `matchesAssignee` handle GitHub logins cleanly alongside Linear IDs/emails).
   - For roots with `subIssuesTotal > 0`, fetch `/sub_issues`, filter untrusted authors and PRs, and evaluate children as candidates.
   - For candidates with `blockedByCount > 0` (from `issue_dependencies_summary.blocked_by`, falling back to `total_blocked_by` when `blocked_by` is absent), fetch `GET repos/{repoPath}/issues/{number}/dependencies/blocked_by`.
   - For each open blocker not carrying `eligible.labels`, check its parent via `GET .../parent` when `parent_issue_url` is set.
   - Escalate out-of-scope blocked candidates via `claim`, `comment`, and `reassignToHuman`.
4. Wire `github-issues` into `buildTriageDeps` (`src/factory/build.ts`) and relax the Linear-only credential check + pass `repoSlug` in `cmdTriage` (`src/cli/commands.ts`).
5. Add comprehensive unit tests in `test/source/github.test.ts`, `test/factory/`, and `test/triage/` / `test/cli/`.
6. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 3: Make `ghostrail doctor` source-aware

1. Update `checkGithubCredential` in `src/doctor/checks.ts` to accept an optional `{ required?: boolean }` parameter so missing GitHub tokens produce `fail` when GitHub Issues is the active source (preserving default `warn` for Linear).
2. Add `GitHubProbeResult` and `checkGithubProbe` (`id: "probe:github-auth"`) in `src/doctor/checks.ts`.
3. Add `probeGitHubAuth` in `src/doctor/probes.ts` to execute the real GitHub issues API query (`gh api` with `per_page=1` and the configured `eligible` filter, resolving viewer login when `assignee === "me"`), classifying 401/auth errors vs other failures.
4. Update `runDoctor` (`src/doctor/run.ts`) and `DoctorDeps` to dispatch on `source.kind`:
   - For `github-issues`: omit `credential:linear` and `probe:linear-auth`, pass `{ required: true }` to `checkGithubCredential`, and run `probeGitHubAuth` -> `checkGithubProbe`.
   - For `linear` or unparsed config: preserve existing checks and order unchanged.
5. Export new functions/types from `src/doctor/index.ts`.
6. Add unit tests in `test/doctor/checks.test.ts`, `test/doctor/probes.test.ts`, and `test/doctor/run.test.ts`.
7. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 4: Update documentation and run full verification

1. Update `README.md`, `docs/config.md`, `docs/setup.md`, and `specs/doctor-command.spec.md` (if needed) to document `in_progress_label`, `human_assignee`, GitHub Issues triage and epic/dependency support, and source-aware `doctor`.
2. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:e2e`.
3. Commit documentation updates atomically, push branch, open PR referencing `TJ-2302`, move `TJ-2302` to `In Review`, and monitor CI and roborev checks.

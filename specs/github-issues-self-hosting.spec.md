# Spec: GitHub Issues self-hosting safety (TJ-2304)

Source of intent: TJ-2304 ("GitHub Issues self-hosting safety: auto-close PR keyword, single-account handback, and in-progress label filtering"). Written before implementation to serve as a black-box verification oracle.

## Problem

After GitHub Issues parity landed in PR #184 (TJ-2302), three gaps remain when self-hosting a Ghostrail factory on `[source].kind = "github-issues"`:

1. Pull requests opened by `GitHubPublisher` link the GitHub issue URL in the footer (`Factory run for GH-<N>.`), but omit a GitHub closing keyword (`Closes #<N>` or `Closes <owner>/<repo>#<N>`). Merging the PR leaves the issue open, so dependent sub-issues gated by `blocked_by` (`blocker.state === "closed"`) never unblock automatically.
2. When a factory runs with a single GitHub account (the maintainer's own `GH_TOKEN`, where `viewer` equals `human_assignee`, `review.notify_assignee`, or the issue author) and an unassigned or label-based queue (`eligible = { state = "open", label = "factory", assignee = "unassigned" }`), `GitHubIssuesSource.reassignToHuman()` removes `viewer` and `in_progress_label`, skips re-adding `target` because `target === viewer`, and leaves the issue open, labeled `factory`, and unassigned. On the next tick, `runTick` claims and re-runs `blocked`, `noop`, or abandoned items again at full agent cost.
3. `GitHubIssuesSource.listEligible()` does not filter out issues (or epic sub-issues) carrying `in_progress_label`. When `eligible.assignee` is `"me"` or omitted, already-claimed items are still returned and count toward `maxItems`, starving unstarted items until `claim()` later rejects them.

## Behavior

### 1. Auto-close GitHub Issues on PR merge

Update `prBody(item, summary, testPlan, options?)` in `src/publish/githost.ts`, `GitHubPublisher` in `src/publish/github-publisher.ts`, and `buildLoopDeps` in `src/factory/build.ts`:

- Add an optional fourth parameter `options?: PrBodyOptions` to `prBody` with `{ repoSlug?: string }`.
- Match GitHub issue IDs strictly with `/^GH-([1-9]\d*)$/` (canonical uppercase `GH-` followed by a positive integer with no leading zeros).
- When `item.id` does **not** match `/^GH-([1-9]\d*)$/` (for example Linear IDs such as `TJ-123` or invalid IDs such as `GH-0`, `GH-042`, `GH-abc`), `prBody` produces byte-for-byte identical output to `specs/readable-pr-body.spec.md`.
- When `item.id` matches `GH-<N>`:
  - If `item.url` is absent or empty/whitespace-only: emit `Closes #<N>`.
  - If `item.url` is present and non-empty:
    - Parse `item.url` as an `http:` or `https:` URL whose pathname matches `/^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/issues\/([1-9]\d*)\/?$/` and whose issue number equals `N`.
    - If `item.url` does not match that GitHub issue URL shape or names a different issue number (for example, a Linear URL `https://linear.app/acme/issue/GH-42` from a Linear team with key `GH`), emit **no** closing keyword so Ghostrail never closes an unrelated GitHub issue.
    - If `item.url` matches `<owner>/<repo>/issues/<N>`:
      - When `options?.repoSlug` is provided and equals `<owner>/<repo>` case-insensitively: emit `Closes #<N>`.
      - Otherwise (cross-repository issue, or `options?.repoSlug` omitted): emit `Closes <owner>/<repo>#<N>` (GitHub resolves `Closes owner/repo#N` for both same-repo and cross-repo PRs).
- Footer placement: place the closing keyword on its own line in the footer immediately after `item.url` (when present) or after `Factory run for <item.id>.` (when `item.url` is absent), followed by a blank line and `<!-- ghostrail -->`. Example with URL:

  ```markdown
  ---

  Factory run for GH-42.
  https://github.com/owner/repo/issues/42
  Closes #42

  <!-- ghostrail -->
  ```

- All existing `specs/readable-pr-body.spec.md` guarantees continue to hold: section order (`## What changed`, optional `## How to test`, `---`, footer, `<!-- ghostrail -->`), verbatim trimmed summary, marker always last, determinism, and non-mutation of `item`.
- `PublisherOptions` in `src/publish/github-publisher.ts` accepts optional `repoSlug?: string` and forwards it to `prBody`.
- `buildLoopDeps` in `src/factory/build.ts` passes `ctx.repoSlug` into `GitHubPublisher` when defined.

### 2. Single-account safe handback in `GitHubIssuesSource.reassignToHuman()`

Update `GitHubIssuesSource.reassignToHuman(item)` in `src/source/github.ts`:

- Resolve `viewer` via `ensureViewer()` and resolve `target` using the existing precedence: `humanAssignee`, then prior non-viewer assignee recorded before `claim`, then `ownership.author` (comparing logins case-insensitively against `viewer`).
- **Multi-account path** (`target !== undefined && target.toLowerCase() !== viewer.toLowerCase()`):
  - Preserve existing behavior verbatim: remove `viewer` from assignees, add `target` to assignees, and remove `inProgressLabel` when configured. Do not remove eligible queue labels.
- **Single-account or unowned handback path** (`target === undefined || target.toLowerCase() === viewer.toLowerCase()`):
  - **Viewer-assigned queue** (`eligible.assignee === "me"` or `eligible.assignee?.toLowerCase() === viewer.toLowerCase()`): remove `viewer` from assignees and remove `inProgressLabel` when configured. Removing `viewer` already removes the item from the queue; do not strip eligible labels.
  - **Other queues** (`eligible.assignee` is `"unassigned"`, `"none"`, omitted, or another login):
    - Ensure issue ownership (`author`, `assignees`, `labels`) has been read via `viewIssueOwnership(issueNumber)` (reusing the lookup already performed when `target === undefined`).
    - Let `isSingleAccountHuman` be true when `target` matches `viewer` (case-insensitively) or `ownership.author` matches `viewer` (case-insensitively), and let `requireUnassigned` be true when `eligible.assignee` is `"unassigned"` or `"none"`.
    - **If `requireUnassigned` and `isSingleAccountHuman`**: keep `viewer` assigned (do not emit `--remove-assignee <viewer>`, and add `--add-assignee <viewer>` if `viewer` is not currently in `ownership.assignees`), remove `inProgressLabel` when configured, and leave eligible queue labels intact. If no edit flags are needed, skip calling `gh issue edit`. Keeping `viewer` assigned removes both top-level issues and epic sub-issues (whether or not the sub-issue also carries the queue label) from the unassigned queue on subsequent ticks, while preserving queue labels so dependent `blocked_by` issues still treat the handed-back issue as in scope.
    - **Otherwise** (label-only queues without `assignee = "unassigned"`, or truly unowned issues with no human author or target):
      - Find `presentQueueLabels`: labels currently on `ownership.labels` that match any label in `eligible.labels` (case-insensitively).
      - If `presentQueueLabels.length > 0`: remove `viewer` from assignees, remove `inProgressLabel` (if configured), remove each label in `presentQueueLabels` (deduped case-insensitively against `inProgressLabel`), and post a handback note carrying `<!-- ghostrail:handback -->` (wrapped with `GHOSTRAIL_MARKER`) explaining that the queue labels were removed.
      - Else if `requireUnassigned`: keep `viewer` assigned (adding `viewer` if absent) and remove `inProgressLabel` when configured.
      - Else: remove `viewer` from assignees and remove `inProgressLabel` when configured.
- In `fetchBlockers()`, when an open same-repo blocker does not carry all `eligible.labels` directly or via its parent, treat it as in scope if it carries a trusted comment containing `<!-- ghostrail:handback -->` (a blocker whose queue labels were stripped on handback). Generic Ghostrail comments such as failed-run errors or gate failures without `<!-- ghostrail:handback -->` do not mark an unlabeled blocker as in scope, so a manually unlabelled issue still escalates as out of scope.
- Retain the existing `GHOSTRAIL_MARKER` comment deduplication guard in `flagOutOfScopeDependency` as defense-in-depth if a human re-labels an item before closing its out-of-scope blocker.

### 3. Exclude `in_progress_label` issues in `GitHubIssuesSource.listEligible()`

Update `GitHubIssuesSource.listEligible()`, `buildDependencyRoot()`, and `claim()` in `src/source/github.ts`:

- Match `inProgressLabel` case-insensitively against issue labels via a shared helper (`hasInProgressLabel`).
- In `listEligible()`:
  - When `inProgressLabel` is configured, skip any top-level issue whose labels include `inProgressLabel` before adding it to `workable`, before checking `maxItems`, and before querying `/sub_issues` or `/dependencies/blocked_by`.
  - Continue scanning subsequent pages if earlier pages contain skipped `inProgressLabel` issues so already-claimed items never starve unstarted items when `eligible.assignee` is `"me"` or omitted.
- In `buildDependencyRoot()`:
  - When `inProgressLabel` is configured, skip any epic sub-issue whose labels include `inProgressLabel` before querying `/dependencies/blocked_by` or returning it to `resolveEpicDependencies`.
  - If all sub-issues of an epic are skipped (resulting in `children.length === 0`), return `undefined` so the parent epic is never treated as a workable leaf.
- Keep the existing `inProgressLabel` guard inside `claim()`, using the same case-insensitive comparison.

### 4. Documentation

Update `docs/setup.md` and `docs/config.md` to document:

- Automatic `Closes #<N>` / `Closes <owner>/<repo>#<N>` PR footer lines for GitHub Issues, noting that GitHub only auto-closes issues when merging into the repository's default branch (and how merging unblocks dependent sub-issues).
- Single-account GitHub Issues operation: recommending `assignee = "unassigned"` so handback keeps the maintainer assigned, removes `in_progress_label`, and preserves queue labels for both top-level issues and epic sub-issues (unassign to re-enqueue), and explaining label-only queue label stripping (re-add label to re-enqueue) and why epics require `assignee = "unassigned"`.
- `source.in_progress_label` excluding already-claimed items during `listEligible()` discovery as well as `claim()`, especially when `eligible.assignee` is `"me"` or omitted.

## Verification

- `test/publish/pure.test.ts`: same-repo `Closes #<N>`, cross-repo `Closes <owner>/<repo>#<N>`, `GH-<N>` with no URL (`Closes #<N>`), `GH-<N>` with non-GitHub URL (no closing keyword), mismatched URL issue number (no closing keyword), invalid `GH-0`/`GH-042` IDs (unchanged), and Linear IDs like `TJ-123` (unchanged).
- `test/publish/prBody.property.test.ts`: property assertions covering arbitrary `GH-<N>` and non-`GH-<N>` items, verifying closing keyword invariants alongside all existing `readable-pr-body` properties.
- `test/publish/github-publisher.test.ts` and `test/factory/build.test.ts`: `GitHubPublisher` forwarding `repoSlug` to `prBody` and `buildLoopDeps` wiring `ctx.repoSlug`, plus single-account `buildSource` handback under `assignee = "unassigned"`.
- `test/source/github.test.ts`:
  - `reassignToHuman`: single-account `viewer === humanAssignee` (case-insensitive) and `viewer === author` under `assignee = "unassigned"` keeping `viewer` assigned (adding if missing), removing `inProgressLabel`, and preserving queue labels; label-only single-account handback stripping eligible queue labels and posting `<!-- ghostrail:handback -->`; `assignee = "me"` keeping labels intact; unlabeled epic sub-issue under `assignee = "unassigned"` keeping `viewer` assigned and removing `inProgressLabel`; multi-account `viewer !== target` preserving exact existing behavior.
  - `listEligible`: skipping top-level issues with `inProgressLabel` (case-insensitive) under `assignee = "me"`, omitted `assignee`, and `assignee = "unassigned"`, without starving unstarted items across `maxItems` and pagination.
- `test/source/github-triage-dependencies.test.ts`:
  - Skipping `inProgressLabel` epic sub-issues without starving unstarted sub-issues and without querying their blockers.
  - Never returning a parent epic as workable when its only sub-issue(s) carry `inProgressLabel`.
  - Single-account handback preserving in-scope blocker status for dependent top-level issues under both `assignee = "unassigned"` (labels kept) and label-only queues (`<!-- ghostrail:handback -->` marker), while ensuring an unlabeled blocker with only a generic failed-run `<!-- ghostrail -->` comment still escalates as out of scope.
  - Single-account handback preventing re-runs of epic sub-issues that carry their own `factory` label under `assignee = "unassigned"`.
- `test/source/conformance.ts` / `test/source/conformance.test.ts`:
  - Conformance test confirming `listEligible()` excludes in-progress items before applying `maxItems` when `assignee` is `"me"` and when `assignee` is omitted.
  - Conformance assertion confirming an unowned item handed back via `reassignToHuman` is no longer returned by `listEligible()`.
- Full repository checks: `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`.

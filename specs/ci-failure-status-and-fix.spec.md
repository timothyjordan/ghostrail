# Spec: surface a failing PR check and let a human queue a fix (TJ-1670)

Source of intent: TJ-1670 ("CI failures"). Written from the issue text and the
current board/dashboard/respond behavior, not from the implementation this spec
accompanies.

## Problem

`getPrStatus` (`src/publish/githost.ts`, `src/publish/gh.ts`) already fetches a
PR's live GitHub Actions checks, and the board and dashboard already render them
in a run's twirl-down detail panel (`board-run-detail.spec.md`,
`dashboard-run-detail.spec.md`) — but only for a row a human has expanded. A run
whose gate passed and whose PR later fails CI still shows the summary table's
terminal state, "done", with nothing in the collapsed row hinting that GitHub
Actions disagrees.

`respondTick` (`src/respond/respond.ts`) is the only thing that can push a fix to
an open factory PR, and it is driven entirely by fresh, non-marked human
comments (`selectNewComments`). It never looks at CI at all. A human who notices
a failing check today has exactly one lever: leave a PR or tracker comment,
which respond's ordinary comment path already knows how to pick up. There is no
faster path, and nothing stops a human from doing that at the same moment
something else also asks respond to look at the PR, since nothing currently
records "this is already being handled."

## Behavior

### Shared "did CI fail" rule (`src/publish/githost.ts`)

```ts
export function hasFailingCheck(checks: readonly CheckRun[]): boolean;
```

- True when at least one check has a `conclusion` that is present and is not
  `"success"`. This is the same rule `checkLineHtml` in the board and dashboard
  pages already uses to color a single check line red; this function gives it
  one shared, tested definition rather than three ad hoc copies (this module,
  the board's inline script, the dashboard's inline script — the two inline
  copies stay duplicated, since neither page can `import` a server module, but
  they read as this same one-line rule).
- A check still queued or in progress (`conclusion` absent) never counts as
  failing on its own.

### The "CI failed" display state (board `src/board/page.ts`, dashboard `src/dashboard/page.ts`)

- A row whose terminal state is `"done"` and whose PR is still `open` gets its
  live PR status polled on every regular refresh (the board's 5s `/api/runs`
  poll, the dashboard's 10s `/api/ghostrails` poll) — not only while its detail
  panel is expanded, since the whole point is to see this without expanding
  anything. A row that is not `"done"`, or has no `prNumber`, is never polled for
  this; the existing "only poll expanded rows" behavior is unchanged for the
  detail panel's own richer refresh.
- Once that status is known and `available: true`, the row's displayed state
  becomes `"ci-failed"` (styled like `.failed`, distinct CSS class) instead of
  `"done"` when the PR is still open and `hasFailingCheck` on its checks. Text
  shown is "CI failed". Every other state (`blocked`, `failed`, `noop`,
  `skipped`, `in-progress`, or `done` with no failing check) renders exactly as
  it does today.
- Before the first status fetch resolves, a `done` row still shows `"done"` — it
  only flips to `"ci-failed"` once a check is confirmed failing, never
  speculatively.
- The row's existing "Gate" column is untouched: it is the factory's own local
  gate-command results and never reflects GitHub's checks, so it is not
  overloaded to also mean CI status.
- The twirl-down detail panel is unaffected: it already renders every check's
  name, status/conclusion, and link (TJ-1565/TJ-1640), which is the "details" the
  issue asks for.

### Queuing a fix (new `CiFixQueueStore`, `src/respond/ci-fix-queue.ts`)

```ts
export interface CiFixQueueStore {
  has(prNumber: number): Promise<boolean>;
  add(prNumber: number): Promise<void>;
  remove(prNumber: number): Promise<void>;
  /** Every queued PR number, so a tick can drop entries for PRs no longer open. */
  list(): Promise<number[]>;
}
export class MemoryCiFixQueueStore implements CiFixQueueStore { ... }
export class FileCiFixQueueStore implements CiFixQueueStore { ... }
```

- Same shape and the same read-modify-write chaining discipline as
  `FileWatermarkStore`: a `FileCiFixQueueStore` persists a JSON array of PR
  numbers, tolerates a missing or malformed file (empty), and serializes its
  writes so two overlapping calls in one process never lose one.
- A `"ci-failed"` row (board or dashboard) gains a "Fix CI" button. Clicking it
  `POST`s to a new route (below) that calls `add(prNumber)` and nothing else —
  no live GitHub or Linear call happens from the board/dashboard process. The
  button disables and relabels "queued" on success; a failed request re-enables
  it, matching the existing revert-on-failure pattern the run/pause checkbox
  already uses.
- The button and route only ever exist for a PR that is still open; a merged or
  closed PR is never offered one.

### Board route (`src/board/server.ts`)

```
POST /api/runs/:id/queue-ci-fix
```

- `BoardOptions` gains an optional `ciFixQueue?: CiFixQueueStore`.
- Unknown run id: 404, matching `/api/runs/:id`. A run with no `prNumber`: 404,
  `{ error: "no pull request for this run" }`, matching the existing
  `pr-status` route's wording for the same mistake. No `ciFixQueue` configured:
  503, `{ error: "this board cannot queue a CI fix" }`, matching `/api/control`'s
  503 for a board with no `control` dep. Otherwise: 200, `{ queued: true }`.
- Gated by the same per-request token check every other route already goes
  through.

### Dashboard route (`src/dashboard/routes.ts`, `src/dashboard/server.ts`)

```
POST /api/queue-ci-fix?path=<ghostrail path>&run=<runId>
```

- `DashboardDeps` gains an optional `ciFixQueue(entry: Ghostrail):
  Promise<CiFixQueueStore>`, resolved through the entry like `store` and
  `prStatus`, since the dashboard spans repos and one PR-number queue means
  nothing without knowing whose. Async (unlike `store`, which is sync) because
  building it means resolving the ghostrail's state directory, which
  `defaultStateDir` cannot always do synchronously.
- Same missing-`path`/`run`, unregistered-`path`, unknown-run, and
  no-PR-on-the-row 400/404 answers `pr-status` already gives for a malformed or
  unmatched request.
- Refused with the same `isCrossOriginWrite` guard the `watch` route already
  applies to every write on this server.
- No `ciFixQueue` dep configured: 503, `{ error: "this dashboard cannot queue a CI fix" }`.
- Otherwise: 200, `{ queued: true }`.

### Where the queue lives (`src/factory/build.ts`, `src/cli/commands.ts`)

- `buildRespondDeps` builds its `RespondDeps.ciFixQueue` as a
  `FileCiFixQueueStore` at `<stateDir>/ci-fix-queue.json`, the same `stateDir`
  `watermarks.json` already lives in.
- `cmdBoard` builds the same `FileCiFixQueueStore` over `store.dir` (which
  resolves to the identical directory `stateDirFor` gives `buildRespondDeps` for
  the same repo and config) and passes it to `createBoardServer`.
- `cmdDashboard`'s `dashboardDeps` resolves a `FileCiFixQueueStore` per entry the
  same way it resolves `prStatus`: lazily, over `stateDir(entry)`.
- This is deliberately a plain file next to the store, not a store-backed
  concept: it is a request queue with no history worth keeping once handled, the
  same reasoning `control.json` already uses for the run/pause flag.

### Picking it up (`src/respond/respond.ts`)

- `RespondDeps` gains an optional `ciFixQueue?: CiFixQueueStore`. Omitted, every
  behavior below is skipped and `respondTick` behaves exactly as it does today.
- At the top of `respondTick`, once `prs` (the open, factory-labeled PRs) is
  known, any number the queue holds that is not among them is removed
  (best-effort; a lookup failure here is logged and does not fail the tick). A
  PR that closed or merged since it was queued can never be picked up, so
  leaving its entry behind would only make it wait forever.
- For each remaining open PR, `respondTick` also asks whether it is queued. A
  queued PR is never a no-op purely for having zero fresh comments; whether it
  becomes work depends on what its live status actually says (next point) —
  fresh comments alone (queued or not) continue to work exactly as before.
- For a queued PR, `respondTick` calls `deps.host.getPrStatus(pr.number)`.
  - The call fails (network, a revoked token): the entry is left queued for the
    next tick, and this tick treats the PR exactly as if it were not queued
    (falls back to fresh-comments-only handling).
  - It succeeds and `hasFailingCheck` is false (already fixed, or nothing ever
    actually failed): the entry is dequeued immediately and this tick treats the
    PR as not queued. No agent run, no comment, for a request that turned out to
    need nothing.
  - It succeeds and `hasFailingCheck` is true: this is a CI-fix attempt. Before
    provisioning a workspace, `respondTick` posts one comment on the GitHub PR
    (`deps.host.postComment`, wrapped in `markedComment` exactly like every
    other respond-authored comment) saying a fix is being attempted, listing the
    failing check names. When `deps.source` is configured and the PR's branch
    resolves to a tracker issue id (`extractIssueId`, the same helper
    `listTrackerComments` already uses), the same announcement also goes to the
    tracker via `deps.source.comment` (which already appends the tracker's own
    marker — see `LinearSource.comment`). This is the "ghostrail comment tag"
    the issue asks for: both comments carry the marker, so `selectNewComments`
    on a later tick still ignores them as ghostrail's own, and a human seeing
    them knows not to also leave one asking for the same fix.
  - The agent then runs with a feedback document at `FEEDBACK_PATH`
    (`.ghostrail/feedback.md`) built from whichever sections actually apply: a
    "New feedback to address" section (`renderFeedback`, unchanged) only when
    `fresh` is non-empty, and a "CI failure to fix" section
    (`renderCiFailureFeedback`, new, same file) naming every failing check, its
    conclusion, and its URL when it has one. A queued PR with no fresh
    comments — the common case — gets only the CI section, not an empty
    "New feedback" heading with nothing under it.
  - Once that attempt reaches a terminal outcome (`done`, `blocked`, `failed`,
    or a `noop` with no committable change) and the PR's ordinary
    `routeRespond` handling has posted its usual comment, the queue entry is
    removed, on every path — mirroring the watermark, which already advances
    "on every path (success, blocked, or failed)".
- A PR that is neither queued (or was dequeued above as not actually failing)
  nor carrying fresh comments remains a no-op, exactly as today.

### Prompts (`prompts/respond.md`, `templates/code/prompts/respond.md`, `templates/content/prompts/respond.md`)

- The "feedback" managed region's body gains one clause noting that
  `.ghostrail/feedback.md` may also carry a failing-CI-checks section when a
  human queued a fix, and that this is what the agent should address in that
  case. `resolve-issue.md`'s equivalent note for `COMMENTS_PATH` in
  `comment-thread-in-workspace.spec.md` is the precedent for wording a prompt
  change this small as part of the same region.

## Unaffected

- `getPrStatus`, `parsePrStatus`, `CheckRun`, and `PrStatus` themselves: this
  only adds a pure predicate over the `checks` array they already produce.
- The board and dashboard's twirl-down detail panels: already correct per
  TJ-1565/TJ-1640, and not restructured here.
- `respondTick`'s existing fresh-comment path, `selectNewComments`, the merge
  command flow, and the watermark store: untouched, and still the only way a PR
  with no queued CI-fix request gets picked up.
- `[output].auto_merge` and anything about merging a PR: this feature only ever
  asks the agent to push a fix to the existing branch, the same as any other
  respond pass; it never merges.
- A run's `RunRow.state` in the store: still only ever `done`/`blocked`/
  `failed`/`noop`/`skipped`/absent. `"ci-failed"` is a display-only state the
  page computes from a live PR status fetch layered on top of a stored `"done"`;
  nothing is written back to the store for it.

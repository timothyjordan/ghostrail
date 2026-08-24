# Spec: dashboard review mode and a merge-trigger button (TJ-1657)

Source of intent: TJ-1657. Written before the implementation.

## Problem

The cross-ghostrail dashboard (`ghostrail dashboard`) shows every registered
ghostrail's recent runs as a table that twirls open into a detail panel
(`specs/dashboard-run-detail.spec.md`). That is a good "what happened across
everything" view, but there is no way to sit with one run at a time and page
through a ghostrail's history the way a reviewer works through a queue: open
one, read it, move to the next.

Separately, `specs/resolve-conflicts-and-merge.spec.md` gives a PR a way to be
told "resolve your conflicts with the base branch and merge" — but only by a
human literally typing the phrase "resolve conflicts and merge" into a GitHub
PR comment or a Linear issue comment. There is no dashboard affordance for it;
an operator looking at a run's detail panel who wants that has to leave the
dashboard, find the PR or the tracker issue, and type the sentence by hand.

## Behavior

### The review link (`src/dashboard/page.ts`)

- Each ghostrail's header line (the `.top` row: watch checkbox, name, live
  state pill, path) gains a "review" link.
- The link points at `review?path=<that ghostrail's path>`, carrying the
  dashboard's token the same way every other link and fetch on the page
  already does (`api()`).
- The review mode it opens is scoped to that one ghostrail: it is reached from
  a specific ghostrail's row and never mixes runs from more than one ghostrail
  into a single sequence. It does not exist as a cross-ghostrail feed.
- The review link keeps the tab it is clicked in. It is the one link the
  dashboard renders that does not leave the dashboard, so TJ-1653's
  new-tab rule (which exists so following a link off the dashboard does not
  lose the dashboard) does not apply to it: review mode carries its own link
  back, and opening it in a second tab would strand the first one.

### The review page (`src/dashboard/review-page.ts`, served by `src/dashboard/server.ts`)

- A new route, `GET /review`, serves a standalone HTML page (own inline
  `<script>`, matching how `page.ts` and the board's `page.ts` already ship).
- The page reads `path` (required — which ghostrail), `run` (optional — which
  run to open first) and `token` (optional, forwarded onto every fetch and
  link the same way the main dashboard page does) from `location.search`.
- On load it fetches `GET /api/runs?path=<path>` for the full, unsliced run
  history of that one ghostrail (see below) and shows one run's full detail at
  a time:
  - The run named by `run`, when that id exists in the fetched list.
  - Otherwise the newest run (index 0, since `listRuns` already returns
    newest-first).
  - A ghostrail with no runs at all renders a "no runs yet" state instead of a
    detail panel, with no Prev/Next controls.
- The detail shown for the current run is the same information the twirl-down
  panel already renders (item id and kind, branch, backend, cost, token
  counts, every gate step with its name/pass-fail/duration, the error text,
  the completion comment, the PR link, every artifact as a link to
  `/api/artifact`), plus, when the run has a `prNumber`, the same live PR
  state and CI checks the twirl-down panel fetches from `/api/pr-status`.
- Because it is the same panel, it follows the same two rules the twirl-down
  panel follows:
  - Every link it renders points off the dashboard, so every one of them
    carries `target="_blank" rel="noopener noreferrer"`, and the run's item id
    and title link to the run's `url` when it has one (TJ-1653).
  - A run with no `finishedAt` reads "still running" rather than "finished"
    with nothing after it (TJ-1650).
- Prev and Next controls step one position through the fetched run list
  (newest-first order), disabled at the ends (Prev on the newest run, Next on
  the oldest). Stepping does not re-fetch the run list; it re-renders from
  what is already in memory and updates the page's own query string (`run=`)
  so the URL keeps naming the run currently on screen.
- A link back to the main dashboard is present on the page.

### Listing one ghostrail's whole run history (`src/dashboard/routes.ts`, `src/dashboard/server.ts`)

- `GET /api/runs?path=<ghostrail path>` returns
  `{ name, path, runs: RunRow[] }` for the one named ghostrail: every run
  `listRuns({})` returns for it, newest first, **not** capped at the five the
  main listing shows (`RUNS_PER_GHOSTRAIL`). This is what makes Prev/Next over
  a ghostrail's whole history possible; the existing `/api/ghostrails` listing
  stays capped, unchanged, for its own purpose (a fleet overview, not a
  reviewing queue).
- Missing or empty `path`: 400, `{ error: ... }`.
- `path` matching no registered ghostrail: 404,
  `{ error: "no registered ghostrail at that path" }`, the wording the other
  detail routes already use for the same mistake.
- Any method other than `GET`: 405.
- Behind the same token check every other route already has.

### Triggering resolve-conflicts-and-merge from the dashboard (`src/dashboard/server.ts`, `src/dashboard/routes.ts`, `src/dashboard/page.ts`, `src/dashboard/review-page.ts`)

- A "resolve conflicts and merge" button appears wherever a run's detail is
  rendered and the run has a `prNumber`: the twirl-down panel in the main
  dashboard listing, and the review page's single-run detail.
- Clicking it `POST`s to `/api/merge?path=<ghostrail path>&run=<runId>`.
- The route's job is narrow and matches its name: it posts one **unmarked**
  comment to that run's PR containing the literal phrase
  `"resolve conflicts and merge"` (see `MERGE_COMMAND_PHRASE` in
  `src/respond/select.ts`), through `DashboardDeps.mergeTrigger`, worded as a
  human typing the instruction would word it. It does **not** provision a
  workspace, run an agent, or merge anything itself — that is
  `resolveConflictsAndMergeSafely`'s job (`src/respond/merge.ts`), reached the
  same way it already is when a human posts that comment by hand: the next
  `ghostrail respond` (or `watch`) tick picks it up. Duplicating that flow
  inside an HTTP handler would mean two implementations of the same
  conflict-resolution-and-merge behavior to keep in sync; posting the same
  trigger comment a human would keeps there being exactly one.
- Because the posted comment carries no ghostrail marker, it reads to the next
  respond pass exactly like a human's comment: fresh, unmarked, and (unless
  the operator's own account is itself listed in `[respond]`'s self-logins)
  not self-authored, so `selectNewComments` does not filter it out.
- Request handling, in precedence order:
  - Any method other than `POST`: 405, `{ error: "use POST" }`.
  - A cross-origin write (`isCrossOriginWrite`, the same guard `/api/watch`
    already applies): 403.
  - Missing or empty `path` or `run`: 400, `{ error: ... }`.
  - `path` matching no registered ghostrail: 404,
    `{ error: "no registered ghostrail at that path" }`.
  - `run` matching no run in that ghostrail's store: 404,
    `{ error: "not found" }`.
  - A run whose row has no `prNumber`: 404,
    `{ error: "no pull request for this run" }`.
  - No `mergeTrigger` dep configured: 503,
    `{ error: "this dashboard cannot post PR comments" }` — the dashboard
    still serves everything else with no `gh` access at all, the same
    tolerance `prStatus` already has.
  - `mergeTrigger` rejects (revoked token, `gh` missing, the API down): 502,
    `{ posted: false, error: <message> }`. Not a 500: this is a real, named
    failure of the one thing the route does, not an unexpected server error.
  - Otherwise: 200, `{ posted: true }`.
- `DashboardDeps` gains an optional
  `mergeTrigger(entry: Ghostrail, prNumber: number): Promise<void>`. It takes
  the entry, not just the PR number, for the same reason `prStatus` does: the
  dashboard spans repos, and a PR number means nothing without one. Optional
  for the same reason `prStatus` is: a dashboard on a machine with no `gh` and
  no credentials serves everything else unchanged.
- The button disables itself for the duration of an in-flight request and
  shows the result inline (posted, or the error) rather than claiming a merge
  happened — the actual conflict resolution and merge is asynchronous, run by
  the next respond pass, exactly as it already is for a human-typed comment.

## Unaffected

- `ghostrail board` (`src/board/*`): no review page, no merge-trigger route,
  and no new button. The issue's "ghostrail section, header line" is the
  per-ghostrail block the cross-ghostrail dashboard already renders; the
  per-repo board has no analogous multi-ghostrail listing to add a link to.
- `specs/resolve-conflicts-and-merge.spec.md` and everything in
  `src/respond/*`: the merge-trigger route only posts a comment. The command
  phrase, its detection (`isMergeCommand`), the watermark and self/marker
  filtering, the one-at-a-time concurrency, and the whole
  conflict-resolution-and-merge flow are untouched.
- `[output].auto_merge`: stays false, never read or written by this feature.
- `GET /api/ghostrails`, `GET /api/pr-status`, `GET /api/artifact`,
  `POST /api/watch`: unchanged in shape and behavior.
- Token authentication and the non-loopback bind rule: `/review`,
  `/api/runs`, and `/api/merge` are gated exactly like every existing route,
  through the same per-request token check in `createDashboardServer`.

# Spec: run detail on the cross-ghostrail dashboard (TJ-1640)

Source of intent: TJ-1565 ("Ghostrails dashboards detail"), which asked for this
on "individual ghostrail boards **and the all board**", and TJ-1640, which
covers the half that was never built. Written from those issues and from
`specs/board-run-detail.spec.md`, which is the contract the board already
meets, not from the implementation this spec accompanies.

## Problem

TJ-1565 shipped run detail on the per-repo board only. Its feature commit
touched `src/board/*` and never `src/dashboard/*`. The cross-ghostrail
dashboard is the surface an operator actually leaves running, since
`ghostrail start` brings it up while the per-repo boards usually stay stopped,
and it still renders each run as one line of a bullet list:

```
itemId — state — title
```

Nothing else about a run is reachable from it. There is no way to see why a run
failed, what ghostrail posted back to the tracker, whether the PR it opened has
merged, or whether CI is running.

The API could not feed a detail panel even if the page had one.
`GhostrailView["runs"]` narrows each row to `runId`, `itemId`, `state`, and
`title`, discarding the rest of a `RunRow` that `collectViews` is already
holding. `parseDashboardRoute` serves two API routes, `ghostrails` and `watch`.

## Behavior

### What a listing carries (`src/dashboard/server.ts`)

- `GhostrailView["runs"]` becomes `RunRow[]`: the whole row for each of the
  five most recent runs, as `listRuns` already returned it, instead of four
  fields copied off it. The narrowing was the only thing standing between the
  dashboard and a detail panel, and removing it costs nothing: the rows are
  already read, already sliced, and already in memory.
- Unchanged: five runs per ghostrail, newest first; a ghostrail whose health is
  not `ok` reports no runs; a store that cannot be read yields `[]` rather than
  failing the whole listing.

### Where a ghostrail's store comes from (`src/dashboard/server.ts`)

- `DashboardDeps` gains an optional `store(entry: Ghostrail): RunStore`. When
  absent, the server builds the same `FileStore` over `repoStateDir(entryKey(
  entry), ...)` it builds today, so real callers behave identically and tests
  can drive the new routes without a filesystem.
- Every store read goes through it, `collectViews` included, so there is one
  answer to "which store belongs to this ghostrail" rather than two.

### Live PR status (`src/dashboard/server.ts`)

- `DashboardDeps` gains an optional
  `prStatus(entry: Ghostrail, prNumber: number): Promise<PrStatus>`. It takes
  the entry, not just the number: the dashboard spans repos, and a PR number is
  only meaningful against one of them. This is the dashboard's counterpart to
  the board's narrow `PrStatusReader`, and like it, depends on nothing of
  `GitHost` beyond the one call.
- A dashboard built without it serves everything else unchanged and reports PR
  status as unavailable, which is what lets the dashboard run on a machine with
  no `gh` and no GitHub credentials at all.

### The dashboard's new routes (`src/dashboard/routes.ts`, `src/dashboard/server.ts`)

Both are `GET` and answer 405 to any other method, both sit behind the same
token check as every existing route, and both name their ghostrail with a
`path` query parameter. `path` is the selector because it is what the `watch`
route already uses and what the deps map is keyed on. It is a query parameter
rather than a path segment because a ghostrail's identity
(`github.com/owner/name`, or an absolute filesystem path) does not survive one.

Both keep the two-segment shape every other route has, and inherit the parser's
long-standing treatment of empty path segments as noise, so `/api/artifact/`
and `//api/artifact` reach the route exactly as `/api/watch/` always has. That
is deliberate rather than sloppy: a proxy or a hand-written link produces those,
and they name the same resource by every reading.

`GET /api/pr-status?path=<ghostrail path>&run=<runId>`

- Missing or empty `path` or `run`: 400, `{ error: ... }`.
- `path` matching no registered ghostrail: 404,
  `{ error: "no registered ghostrail at that path" }`, the wording `watch`
  already uses for the same mistake.
- Unknown run id: 404, `{ error: "not found" }`.
- A run whose row has no `prNumber`: 404,
  `{ error: "no pull request for this run" }`.
- No `prStatus` dep configured: 200, `{ available: false }`.
- `prStatus` rejects (revoked token, `gh` missing, API down): 200,
  `{ available: false, error: <message> }`. Never a 500: a route whose whole
  job is "tell me what is known" answers "not known" rather than failing.
- Otherwise: 200, `{ available: true, ...status }`.

`GET /api/artifact?path=<ghostrail path>&hash=<sha256>`

- Missing or empty `path`, or a missing or empty `hash`: 400. A parameter that
  was never supplied is the caller's mistake, and reads the same on both routes.
- A `hash` that is present but is not 64 lowercase hex characters: 404, refused
  before it reaches a store, per TJ-1641. Present-but-wrong is a well-formed
  request for something that cannot exist, which is a different answer from
  never having asked at all.
- `path` matching no registered ghostrail: 404.
- A hash the store does not hold: 404.
- Otherwise: 200, `application/octet-stream`, the artifact's bytes.

### The dashboard page (`src/dashboard/page.ts`)

- Each ghostrail keeps its current header: the watch checkbox, the name, the
  live-state pill, and the path. The copy about the checkbox being desired
  state and the pill being live state stays exactly as it is.
- Below that header, the bullet list becomes a table with one row per run and
  the columns the board uses: run id, item, state, backend, gate marks, PR, and
  when. A ghostrail with no runs keeps its current one-line note.
- Every run row carries a twirl-down triangle that rotates open, expanding an
  inline detail panel for that run and rotating back to collapse it. Any number
  of rows across any number of ghostrails may be open at once.
- The detail panel renders, when present on the row: item id and kind, branch,
  backend, cost, token counts, every gate step with its name, pass/fail and
  duration, the error text, the completion comment, the PR link, and every
  artifact as a link to `/api/artifact`.
- A run whose row has a `prNumber` also fetches `/api/pr-status` when it is
  expanded, and renders:
  - `available: false`, with or without an `error`: a muted "status unknown"
    line. Never a blank panel, never an alarm.
  - `available: true`: the PR's open/closed/merged state, the merge time once
    merged, and one line per CI check with its name, its status or conclusion,
    and a link when the check has a `url`.
- The page already polls `/api/ghostrails` every 10s. Expanded rows survive
  that re-render, and each expanded row with PR status refetches it on the same
  interval, so a check moving from running to a conclusion, or a PR becoming
  merged, appears without a reload. Collapsing a row stops its polling.
- Everything with a link is an `<a href>`: the PR, each CI check, each
  artifact.

## Unaffected

- The `watch` route, its cross-origin guard, and the registry write behind it.
- Token authentication, the non-loopback bind rule, and the refusal to serve a
  writable dashboard unauthenticated off loopback.
- The board. This change reads the board's spec as a contract to match, and
  changes none of its code.
- Anything about starting or stopping ghostrails: the dashboard still never
  does either, and neither new route writes anything.

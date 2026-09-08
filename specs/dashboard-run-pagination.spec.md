# Spec: pagination for a ghostrail's run table on the dashboard (TJ-1697)

Source of intent: TJ-1697 ("Add pagination to dashboard"). Written from the
issue text and the current behavior of `ghostrail dashboard`
(`specs/dashboard-run-detail.spec.md`, `specs/dashboard-review-mode.spec.md`),
not from the implementation this spec accompanies.

## Problem

The cross-ghostrail dashboard (`ghostrail dashboard`) renders each registered
ghostrail's own section with a table of its runs, but `GhostrailView["runs"]`
is capped at `RUNS_PER_GHOSTRAIL` (five), newest first, with no way to see
anything older. An operator who wants to look back further than the last five
runs of a project has no way to do it from this page — the only other way to
walk a ghostrail's full history is the single-run-at-a-time review mode
(`/review?path=...`), which pages through runs that need action, not every
run, and shows one at a time rather than a table.

The issue asks for pagination controls on each ghostrail's section: step one
page forward or back, jump to the first or last page, and a dropdown choosing
how many runs a page holds, defaulting to 5, with 10, 15, 20, 25, and 30 as
the other choices.

## Behavior

### Serving a page of runs (`src/dashboard/routes.ts`, `src/dashboard/server.ts`)

- `GET /api/runs?path=<ghostrail path>` gains two optional query parameters,
  `page` and `pageSize`. Its existing contract
  (`specs/dashboard-review-mode.spec.md`) is unchanged when neither is
  supplied: the response carries every run the store holds for that
  ghostrail, newest first, unsliced. This is what the review page keeps
  relying on; it never sends either parameter.
- When `page` and/or `pageSize` is supplied, the `runs` array in the response
  is sliced to that page (1-indexed) of that size from the full, newest-first
  list. A `page` past the end returns an empty `runs` array, not an error.
- The response gains a `total` field: how many runs the store holds for that
  ghostrail in total, independent of `page`/`pageSize` and always present,
  including when neither parameter is supplied (so a caller that already
  fetches the unsliced list gets the count for free instead of computing
  `runs.length` itself, which would be wrong once `runs` is sliced).
- Parsing is forgiving, the way `/api/log`'s `limit` already is: a missing,
  non-numeric, non-integer, or non-positive `page` or `pageSize` falls back to
  its default (`page` 1, `pageSize` the same 5-run default the table already
  used) rather than answering 400. A `pageSize` is clamped to a generous upper
  bound so a hostile or malformed value can't force an unbounded read; the
  dashboard's own dropdown never asks for more than 30.
- Every other rule already documented for this route is unchanged: missing or
  empty `path` is 400; an unregistered `path` is 404
  `{ error: "no registered ghostrail at that path" }`; a method other than
  `GET` is 405; the same token check as every other route.

### The run table's pagination controls (`src/dashboard/page.ts`)

- Each ghostrail's run table gains a pagination bar directly below it, present
  whenever the table is (i.e., whenever the ghostrail has at least one run).
  It has, in order:
  - A button that jumps to the first page.
  - A button that steps back one page.
  - A "page X of Y" position readout. Until the ghostrail's total run count is
    known, `Y` is omitted ("page X") rather than guessed.
  - A button that steps forward one page.
  - A button that jumps to the last page.
  - A dropdown of page sizes: 5, 10, 15, 20, 25, 30, defaulting to 5.
- The first/back buttons are disabled on page 1. The forward/last buttons are
  disabled once the total run count is known and the current page is the last
  one; before the total is known they stay enabled, since asking to go
  further is how the page discovers there is nowhere further to go.
- Choosing a page size re-fetches that ghostrail's runs at that size and
  returns to page 1. Stepping to a page fetches that ghostrail's runs for the
  newly selected page from `GET /api/runs?path=...&page=...&pageSize=...`.
  Each ghostrail's page and page size are independent of every other
  ghostrail's on the same dashboard — the issue asks for controls "on each
  ghostrail section", not one pager shared across the whole page.
- A page that turns out to be past the real end (the page size grew past what
  is left, or runs were pruned out from under a stale page number) is clamped
  back onto the real last page and re-fetched, rather than left showing an
  empty table while the pager claims there is more.
- The table itself, once a page of runs has been fetched, renders exactly that
  page's rows the same way it always has: same columns, same twirl-down detail
  panel, same expansion behavior. Before the first fetch for a ghostrail
  resolves (the moment right after the page loads), the table shows the same
  five most recent runs `GET /api/ghostrails` already returned, so there is no
  empty flash while pagination data is in flight.
- Pagination state (current page, page size, and the fetched page's rows)
  survives the page's existing 10-second poll, the same way an expanded run
  row and an open log section already do: the poll re-fetches each
  ghostrail's *current* page, not page 1, so a re-render never silently
  resets what the operator is looking at.
- A ghostrail with no runs at all keeps its existing "no runs yet" (or health
  message) line, with no pagination bar.

## Unaffected

- `GET /api/ghostrails`, `GhostrailView`, `collectViews`, and
  `RUNS_PER_GHOSTRAIL`: the fleet-overview listing keeps capping every
  ghostrail at its five most recent runs, unchanged in shape and behavior.
  Pagination is additive, reached only through `/api/runs`.
- The review page (`src/dashboard/review-page.ts`) and its one-run-at-a-time
  Prev/Next: unchanged. It already fetches every run for its one ghostrail
  through the same route this spec extends, and never sends `page` or
  `pageSize`, so its request and its behavior are untouched.
- The board (`ghostrail board`, `src/board/*`): no pagination bar, matching
  every other cross-ghostrail-only addition to this page
  (`specs/dashboard-log.spec.md`'s "Unaffected" makes the same call for the
  same reason — the per-repo board is a single-repo view, not the "every
  ghostrail" surface this issue is about).
- Token authentication and the non-loopback bind rule: `/api/runs` is gated
  exactly like every existing route, unchanged by the new query parameters.
- Every other dashboard route and every other part of the run detail panel
  (gate steps, PR status, artifacts, the merge button, the log section):
  unchanged in shape and behavior.

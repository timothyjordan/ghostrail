# Spec: pagination on each dashboard ghostrail section (TJ-1697)

Source of intent: TJ-1697 ("Add pagination to dashboard"). Written from the
issue text and the current behavior of `ghostrail dashboard`
(`src/dashboard/page.ts`, `src/dashboard/server.ts`), not from the
implementation this spec accompanies.

## Problem

The cross-ghostrail dashboard's main page renders one section per registered
ghostrail, each with a table of that ghostrail's runs. The table only ever
shows the five most recent runs: `collectViews` (`src/dashboard/server.ts`)
slices every ghostrail's run list to `RUNS_PER_GHOSTRAIL` (5) before the page
ever sees it, and the page has no way to ask for more. An operator who wants
to find an older run has to leave the section entirely and use review mode
(`specs/dashboard-review-mode.spec.md`), which shows one run's full detail at
a time rather than the table the operator was already looking at.

The issue asks for pagination controls on each ghostrail section directly:
step one page forward or back, jump to the first or last page, and a
dropdown for how many runs to show per page (5, 10, 15, 20, 25, or 30 — 5 is
the default, matching today's fixed page).

## Behavior

### `/api/ghostrails` and `/api/runs` are unchanged

- `collectViews` and `GET /api/ghostrails` keep returning exactly the five
  most recent runs per ghostrail, as they do today. This is what every
  section's default page (page 1, page size 5) renders with no extra
  request — the common case costs nothing new.
- `GET /api/runs?path=<path>` keeps returning that one ghostrail's whole,
  unsliced run history, as it does today for review mode. A section's own
  pagination reuses this exact route instead of adding a new one.

### A ghostrail section pages through its whole history (`src/dashboard/page.ts`)

- Each section keeps its own pagination state, keyed by the ghostrail's
  `path`: a page index, a page size (default 5, the same default the
  section renders with before any pagination happens), and a cache of the
  full run list once fetched. Paging one section never affects another's.
- **The default page (page index 0, page size 5) always renders from the
  listing's own `runs` field** — the five rows `/api/ghostrails` already
  carries — never from a fetch. A section that has never been paginated, or
  that has been paged back to the default, behaves exactly as it does today:
  it updates on the dashboard's normal 10s poll like every other part of the
  listing.
- The first time a section's pagination state would move off the default
  (paging forward or past the last shown row, or picking a page size other
  than 5), the page fetches that one ghostrail's full run list via
  `GET /api/runs?path=<path>` and caches it in memory. Every further
  page/page-size change for that section, in either direction, is computed
  from the cached list with no further request — the same
  fetch-once-then-step-in-memory approach review mode already uses.
- Because the cached list is a snapshot, a section that has paged off the
  default does not pick up runs recorded after the fetch until it pages
  again (a fresh page/page-size change re-fetches only if the cache is
  still empty; an existing cache is reused, not silently invalidated). This
  is a deliberate tradeoff: the alternative is re-fetching a ghostrail's
  whole history on every 10s poll for every section currently off its
  default page, which turns an idle dashboard tab into continual full-history
  reads for however many ghostrails an operator happens to be browsing.
- Paging state, like the existing `expanded` and PR-status caches, is a
  module-level `Map` outside `render()`: the dashboard's 10s poll re-renders
  the whole page without resetting any section's current page or page size.

### The pagination controls (`src/dashboard/page.ts`)

- Rendered directly under a section's run table, only when that ghostrail has
  at least one run (a ghostrail with none keeps today's "no runs yet" note
  and gets no controls).
- Four buttons — first page, previous page, next page, last page — and a
  `<select>` listing page sizes 5, 10, 15, 20, 25, 30, with the section's
  current page size selected.
- **Previous and first are disabled on the first page.** On the default page
  (page 0, page size 5, no fetch yet) this is always true, so they render
  disabled with no request needed to know that.
- **Next and last are disabled once the section is known to be on its last
  page.** Before the full list has been fetched, "known" is a heuristic: a
  default page showing fewer than 5 runs is provably the whole history (the
  listing api already returned every run there is), so next/last are
  disabled; a default page showing exactly 5 might not be the whole history,
  so next/last render enabled and clicking one is what triggers the fetch
  that finds out for certain. Once the full list is cached, next/last are
  exact: disabled iff the current page is the last one the cached list has.
  This stays exact even after paging back to the default page (page 0, page
  size 5): a section that has ever fetched its full list keeps using that
  list's length to decide next/last and the position label's total, rather
  than reverting to the heuristic — otherwise a ghostrail with exactly five
  runs would show "next" as perpetually maybe-enabled.
- Changing the page size resets the section to page 0 (of the new page size)
  and re-slices from the cached (or newly fetched) full list.
- A position label shows the range of runs currently shown, e.g. "6-10 of
  23" once the total is known (the list has been fetched), or plainly "1-5"
  before it is (the default page, where the total is not yet known).

## Unaffected

- `collectViews`, `RUNS_PER_GHOSTRAIL`, and the shape of `GET /api/ghostrails`
  (`specs/dashboard-run-detail.spec.md`'s "five most recent runs" contract):
  unchanged.
- `GET /api/runs?path=<path>` (`specs/dashboard-review-mode.spec.md`):
  unchanged in shape and behavior; this feature is a second caller of the
  same route, not a change to it.
- Review mode (`src/dashboard/review-page.ts`, `GET /review`): unchanged. It
  keeps its own one-run-at-a-time Prev/Next, independent of a section's table
  pagination.
- The board (`src/board/*`): the issue is about the cross-ghostrail
  dashboard's sections; the per-repo board has no analogous multi-ghostrail
  listing and is not touched.
- Token authentication, the watch checkbox and its write route, PR status
  polling, artifact links, and the merge-trigger button: unchanged.

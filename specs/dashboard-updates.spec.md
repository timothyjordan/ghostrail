# Spec: dashboard updates (TJ-1653)

Source of intent: TJ-1653 ("Dashboard updates"). Written from the issue text
and the current behavior of `ghostrail board` and `ghostrail dashboard`, not
from the implementation this spec accompanies.

## Problem

The issue asks for four things:

1. When the ghostrail is running a `respond` pass on an issue, that should be
   visible in the run status, not invisible.
2. Wherever a tracker id appears, it should link to the tracker issue.
3. Every link the board or dashboard renders should open in a new tab/window.
4. The board's summary row should show live PR status (e.g. "merged") instead
   of only the run's own terminal state (e.g. "done").

Two things stood in the way:

- The respond pass (`respondTick` in `src/respond/respond.ts`) never wrote to
  the run store at all. `board-run-detail.spec.md` says so explicitly ("this
  change ... does not add new events to the store for respond-pass activity"),
  so today a respond pass leaves no trace on either `ghostrail board` or
  `ghostrail dashboard`: not while it runs, not once it finishes.
- `RunRow` had no field for the tracker item's URL, so there was nothing to
  link to even for a run the board already shows in full.

## Behavior

### The respond pass writes to the run store (`src/respond/respond.ts`)

> **Partly superseded by TJ-1665** (specs/respond-continues-its-run-row.spec.md).
> A respond pass now reuses the `runId` of the row the PR already has, so it
> continues that row instead of opening one per pass, and it emits `claimed`
> and `pr_opened` only when there is no such row. It also emits
> `agent_finished`, which this spec did not call for. Everything below still
> describes the no-existing-row case exactly.

- `RespondDeps` gains an optional `events?: EventSink`, mirroring `LoopDeps`.
  Omitted, `respondTick` records nothing, exactly like today.
- For a PR with fresh comments to act on, `respondToPr` emits, in order:
  - `claimed`: `itemId` is `PR-<number>` (matching the `WorkItem.id` already
    used for the agent run), `title` is `respond to PR #<number>`, and `url`
    is the PR's URL.
  - `pr_opened`: `prNumber`/`prUrl` for that PR. Reusing this event type (there
    is no separate "already open" variant) is deliberate — `RunRow` only cares
    that a PR became known for the run, not who opened it — and it is what
    lets the PR-status behavior below apply to a respond row exactly like a
    fix-loop row.
  - `outcome`, once the pass resolves: `state` is the `RespondResult.state`
    (`"responded" | "blocked" | "noop" | "failed"`) — deliberately not reusing
    the fix loop's `"done"`, so a respond row reads differently from a fix-loop
    row at a glance. A `"failed"` result's summary becomes the event's `error`;
    every other result's summary (when present) becomes the event's `summary`.
  - A thrown error while provisioning or running the agent also emits an
    `outcome` event with `state: "failed"` and `error` set to the caught
    message, the same way `runItem` in `src/loop/engine.ts` does.
- The conflict-resolving merge pass (`resolveConflictsAndMerge` in
  `src/respond/merge.ts`, added by TJ-1645 after this spec was first written)
  emits the same three events on the same terms. It provisions a workspace and
  runs an agent exactly like the comment-answering pass, so leaving it out
  would leave the longest respond pass the factory runs invisible, which is
  the thing this issue exists to fix. Its `claimed` event uses `itemId`
  `PR-<number>-merge` and title `resolve conflicts with <base> for PR #<n>`,
  matching the `WorkItem` that pass already builds, so a merge pass and a
  comment pass on the same PR are two rows, not one.
- **No event is emitted when there are no fresh comments.** That is the common
  no-op poll (most PRs, most ticks), and recording a row for it would flood the
  store with claims that never provisioned anything. This mirrors why the fix
  loop only claims an item it is actually going to run.
- Recording is best-effort: a sink that throws does not fail or change the
  respond pass's result, matching `emitEvent` in `src/loop/engine.ts`.

### `RunRow` and `RunEvent` gain a `url` (`src/store/events.ts`)

- The `claimed` event gains an optional `url?: string`, and `RunRow` gains the
  same. `applyEvent` copies it onto the row exactly like `title`: present only
  when the event carries it, and it survives later events the way `itemId`
  and `title` already do.
- `src/loop/engine.ts`'s `runItem` sets it from `item.url` (the `WorkItem`'s
  own URL — the tracker issue's URL for a normal fix-loop item) when the
  source item has one.

### Board: a link wherever a tracked id appears (`src/board/page.ts`)

- The main table's Item cell and the detail panel's Item line render `row.url`
  as the link target, wrapping the item's label (`title` or `itemId`, matching
  what is shown today) in an `<a href>` when `row.url` is present. No link when
  it is absent, same as today's plain text.
- This is generic over what the URL points to: a fix-loop row's `url` is the
  tracker issue itself, and a respond row's `url` is the PR it responded to.
  The board does not distinguish the two; it links to whatever `WorkItem.url`
  (or the PR, for respond) it was given.

### Board and dashboard: every link opens in a new tab

- Every `<a href>` element rendered by `src/board/page.ts` and
  `src/dashboard/page.ts` carries `target="_blank" rel="noopener noreferrer"`.
  This covers: the item link (above), the PR link (row and detail panel), CI
  check links, and artifact links on the board; the item link on the
  dashboard.
- `rel="noopener noreferrer"` accompanies `target="_blank"` everywhere it is
  added: a `target="_blank"` link without it lets the opened page's script
  reach back into `window.opener` and repoint the ghostrail's own tab.

### Board: PR status on the main line (`src/board/page.ts`)

- The main table's State cell reflects live PR status once it is known, not
  only the run's own terminal state:
  - While the row's PR status has not resolved, or is `"open"`, or the row has
    no `prNumber`, the cell shows the run's own state exactly as today (the
    run's terminal `state`, or `"in-progress"` when it has none yet).
  - Once the PR status resolves to `"merged"` or `"closed"`, the cell shows
    that word instead — `"merged"` rather than `"done"`, for example. The
    run's own state is still what the detail panel's "PR state" line shows;
    only the summary table's headline label changes.
- To make this visible without expanding every row, the board polls
  `/api/runs/:id/pr-status` for every visible row that has a `prNumber`, on
  the same refresh cycle it already polls `/api/runs` (every 5s) — not only
  for rows the operator has expanded, which is what happens today.
  - A row whose PR status has already resolved to `"merged"` or `"closed"` is
    **not** re-polled on later refreshes: those are terminal, and re-fetching
    forever as run history grows would turn every refresh's cost into
    "however many PRs this repo has ever had," most of which stopped changing
    weeks ago.
  - A row with no `prNumber`, or whose PR status is still `"open"` or unknown,
    is polled every refresh, matching how the detail panel already behaves.

Note on coverage: when this spec was first written, `src/board/page.ts` and
`src/dashboard/page.ts` were inline client-side scripts with no test harness.
TJ-1640 and TJ-1646 since added one for each (a `vm` harness over the
dashboard's script in `test/dashboard/page.test.ts`, and Playwright specs
driving both pages in `e2e/`), so the rendering claims above are covered
there rather than left untested: the item link and the new-tab attribute on
the dashboard in the `vm` tests, and the merged-not-done State cell and the
new-tab attribute on the board in `e2e/board-detail.spec.ts`.

## Unaffected

- `computeStats`, `parseRoute`, and the rest of the board's read API: unchanged.
- The events API (`/api/runs/:id/events`) and the artifact-bytes API
  (`/api/artifacts/:hash`): unchanged.
- `ghostrail triage`: it still writes nothing to the run store. Only the fix
  loop and, after this change, the respond pass do.
- The cross-ghostrail dashboard's own summary table and detail panel, and its
  per-ghostrail PR status: unchanged by this issue. TJ-1640 gave the dashboard
  both, so the earlier version of this spec saying it "gains no PR-status
  polling of its own" is superseded; this issue only adds the item link and
  the new-tab attribute to what TJ-1640 renders. The dashboard's summary State
  cell is deliberately left showing the run's own state: only the board polls
  PR status for unexpanded rows.
- Token authentication on both servers: unchanged.

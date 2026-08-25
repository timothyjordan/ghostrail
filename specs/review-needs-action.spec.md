# Spec: the review page only shows runs that need a person (TJ-1677)

Source of intent: TJ-1677. Written before the implementation.

## Problem

`specs/dashboard-review-mode.spec.md` (TJ-1657) gave the dashboard a review
page that pages Prev/Next through one ghostrail's *entire* run history,
oldest event trail and all: a run still in progress, a run the fix loop
skipped because its claim was lost, a triage pass that looked at an issue and
decided it needed no split, sitting right next to a PR that is actually
waiting on a human. A reviewer working the queue has to click through all of
it to find the handful of runs that are actually theirs to act on.

TJ-1677 asks for the opposite default: review mode should show only runs that
are done and need a person, not a full history browser. The issue's own
examples:

- a PR pushed and ready to merge
- a triage pass that split its issue and is waiting for someone to assign a
  sub-issue (`specs/triage-run-events.spec.md`)
- a run the fix loop or a respond pass handed back to a human: blocked on a
  question, failed outright, or a noop the fix loop reassigned for "a human
  look" (`src/loop/engine.ts`'s `route`, the `noop` and `blocked` cases)

The issue also flags a fourth case as future work, not in scope here: once a
separate ticket adds retrying on CI failure, a `done` run whose CI keeps
failing should show up as needing intervention too. Nothing here anticipates
that; it lands as its own change once retrying exists.

## Behavior

### The rule (`needsAction`, `src/store/events.ts`)

A run row needs a person when all of the following hold, given its `state`
and `kind` (`RunRow`, `src/store/events.ts`):

- `state` is set at all. A row with no terminal `outcome` event yet
  (`IN_PROGRESS_STATE`) is still running; there is nothing to review yet.
- `state` is not `"skipped"`. A skipped run did nothing — its claim was lost,
  or the tick's budget ran out — and the next tick retries it on its own with
  no comment or reassignment (`src/loop/engine.ts`). Nothing for a person to
  do.
- It is not a triage row (`kind === TRIAGE_RUN_KIND`) whose `state` is
  `"noop"`. That is triage completing normally: it looked at the issue and
  decided no split was needed (`src/triage/apply.ts`'s `applyTriagePlan`,
  `plan.status === "noop"` branch). Nothing was handed back.

Every other combination needs action, including a **non**-triage `"noop"`:
the fix loop and a respond pass both treat a noop as "not a failure, not a
success" and hand the item to a human with a comment explaining there was
nothing to change (`src/loop/engine.ts`'s `noopComment`,
`src/respond/respond.ts`'s `routeRespond`) — the same disposition as
`"blocked"`, and exactly the "needs human intervention or input" case the
issue names. So the full set of states that need action, by kind:

| kind          | needs action                                  | does not need action        |
| ------------- | ---------------------------------------------- | ---------------------------- |
| not `"triage"` | `done`, `responded`, `blocked`, `failed`, `noop` | *(none, besides the two rules above)* |
| `"triage"`     | `split`, `failed`                              | `noop`                       |
| either         | —                                               | undefined (in progress), `skipped` |

`needsAction` is a pure function of `{ state, kind }`, so it is tested without
a store, a container, or a tracker.

### `TRIAGE_RUN_KIND` moves to `src/store/events.ts`

`TRIAGE_RUN_KIND` (`"triage"`) used to live in `src/triage/engine.ts`, the
module that sets it on a row. It moves to `src/store/events.ts`, next to
`IN_PROGRESS_STATE`, the other piece of `RunRow` vocabulary shared across
views for the same reason: "one shared constant so the board and the
dashboard cannot spell the same idea two different ways." `needsAction` reads
`kind`, and importing it from `src/triage/engine.ts` would pull the review
page's filter into triage's whole execution graph (the backend, the agent,
the source) for one string constant. `src/triage/engine.ts` re-exports the
same binding, so nothing importing `TRIAGE_RUN_KIND` from there changes.

### The review page filters before it pages (`src/dashboard/review-page.ts`)

- `load()` fetches `GET /api/runs?path=<path>` exactly as before (the route
  itself is unchanged — see "Unaffected"), then keeps only the rows
  `needsAction` accepts before handing them to `render()`. Prev/Next, the
  `run <i> of <n>` counter, and the `?run=` lookup all operate on this
  filtered list, the same way they already operate on `runs` today.
- A `?run=` naming a row that exists in the full history but does not need
  action (already resolved, or filtered for one of the reasons above) is not
  found in the filtered list, so it falls back to the newest actionable run
  index 0, the same rule already used when `?run=` names a row that does not
  exist at all.
- Empty states are told apart, because they mean different things to a
  reviewer:
  - The ghostrail has no runs at all: "no runs yet" (unchanged from today).
  - The ghostrail has runs, but none currently need a person: a new message,
    "nothing needs your attention right now", also with Prev/Next hidden.

## Unaffected

- `GET /api/runs` (`src/dashboard/routes.ts`, `src/dashboard/server.ts`):
  keeps returning every run `listRuns({})` holds for the ghostrail, unfiltered
  and unsliced, exactly as `specs/dashboard-review-mode.spec.md` describes.
  The filter is the review page's own presentation rule, not a change to what
  the route promises a caller — a future caller that wants the whole history
  (an export, a different view) still gets it.
- `GET /api/ghostrails` and its `RUNS_PER_GHOSTRAIL` cap: the fleet overview's
  "last five runs" stays a recency listing, not a needs-action one.
- `GET /api/pr-status`, `POST /api/merge`: unchanged in shape and behavior.
  Whether a run's PR is already merged or closed is not part of this rule —
  it would need a live call per row just to decide what to list, which the
  review page does not do today and this change does not add. A merged PR's
  run still shows as needing action, the same as it does today; the reviewer
  sees the PR is merged from the detail panel's live status once they open it.
- `src/loop/*`, `src/respond/*`, `src/triage/*`: no behavior change, only a
  constant's home moves.
- `[output].auto_merge`: stays false, untouched by this change.

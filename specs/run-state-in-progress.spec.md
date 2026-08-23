# Spec: an unfinished run displays as "in progress", not "?"

Source of intent: TJ-1568. Written before the implementation.

## Problem

A run's row only gets a `state` from a terminal `outcome` event
(`src/store/events.ts`). While a run is still going, `row.state` is
`undefined`. The board already reads that correctly: `src/board/stats.ts`
folds it into `"in-progress"` for its counts, and `src/board/page.ts` falls
back to the same word when rendering a row.

The dashboard (`src/dashboard/page.ts`) instead falls back to `"?"`, which
reads as "something is wrong and we don't know what" for a run that is
actually healthy and still running. The two views disagree on the word for
the exact same situation, and nothing stops them from drifting further.

## Behavior

- A run row with no terminal `state` is "in progress". Both the board and the
  dashboard render it as the literal word `in-progress`, never `?`.
- A run row whose `state` is a terminal value (`done`, `blocked`, `failed`,
  `noop`, `skipped`, or any other string an `outcome` event sets) renders
  exactly that value, unchanged.
- The word used for "no terminal state yet" comes from one shared place
  (`displayState` / `IN_PROGRESS_STATE` in `src/store/events.ts`), not a
  separate `??`/`||` fallback duplicated in each view. `src/board/stats.ts`,
  `src/board/page.ts`, and `src/dashboard/page.ts` all read it from there, so
  the board and the dashboard cannot spell the same idea two different ways
  again.

## Unaffected

- `?` is not removed as a concept. A value that is genuinely unknown (for
  example a malformed or missing field the code cannot otherwise account for)
  may still render as `?`; this change only stops "run has no terminal state
  yet" from being treated as that case.
- The dashboard's own health/error strings (`"no config"`, `"missing"`, a
  thrown error message) are unrelated to a run's outcome state and keep
  rendering as themselves.
- `src/board/stats.ts`'s aggregation behavior (`byState`, `successRate`,
  `medianDurationMs`, `gateFailures`) is unchanged; only the literal it
  buckets undefined states under moves to the shared constant.

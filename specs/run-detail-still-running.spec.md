# Spec: a running run's detail panel says so, not "finished" (TJ-1650)

Source of intent: TJ-1650. Written from the issue text and the current board
and dashboard behavior, not from the implementation this spec accompanies.

## Problem

`detailBodyHtml` in `src/board/page.ts` and `detailHtml` in
`src/dashboard/page.ts` both close a run's detail panel with:

```
"started " + esc(fmtWhen(row.startedAt)) + ", finished " + esc(fmtWhen(row.finishedAt))
```

A run that has not finished has no `finishedAt`, and `fmtWhen` answers the
empty string for a missing timestamp, so an in-progress run's panel reads:

```
started 8/20/2026, 10:00:00 AM, finished
```

That trailing ", finished" with nothing after it reads as a value that failed
to load, which is the opposite of what it means: the run is still going. An
operator is most likely to have the panel open for exactly this run, since it
is the one still doing something.

## Behavior

### Both pages (`src/board/page.ts`, `src/dashboard/page.ts`)

- When a run's row has a `finishedAt`, the panel renders exactly what it
  renders today: `"started " + fmtWhen(startedAt) + ", finished " +
  fmtWhen(finishedAt)`.
- When a run's row has no `finishedAt` (`undefined`, or any other falsy
  value `fmtWhen` would render as the empty string), the panel drops the
  finished clause entirely and instead says the run is still running:
  `"started " + fmtWhen(startedAt) + ", still running"`. It never renders a
  trailing ", finished" with nothing after it.
- Both pages render this line identically, since they share the same line
  today and the issue asks for one fix that covers both.

## Unaffected

- `fmtWhen` itself: still the empty string for a missing or falsy timestamp,
  still a locale time string otherwise. This change only affects how the
  detail line is assembled around it.
- The `started` clause: unaffected, including for a run with no `startedAt`
  (which was already rendering an empty time and stays that way; this issue
  is about the dangling `finished` label specifically).
- Every other line of the detail panel: gate steps, artifacts, error text,
  comment, PR link.

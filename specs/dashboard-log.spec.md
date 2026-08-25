# Spec: the ghostrail log on the dashboard (TJ-1674)

Source of intent: TJ-1674 ("Add the ghostrail log to the dashboard"). Written
from the issue text and the current behavior of `ghostrail watch` and
`ghostrail dashboard`, not from the implementation this spec accompanies.

## Problem

`ghostrail watch` (and the systemd unit `ghostrail start` installs, which runs
it) narrates every tick to its own stdout/stderr, but nothing about that
narration survives past the terminal or `journalctl`. The cross-ghostrail
dashboard (`ghostrail dashboard`) shows a ghostrail's run history, but nothing
about the loop itself: whether it's about to tick, or what it has been doing
between runs (a tick that found nothing eligible, a lock held elsewhere, a
pass that failed before it ever claimed an item). An operator who wants that
has to leave the dashboard and read the daemon's own log.

The issue asks for three things, scoped to each registered ghostrail's block
on the dashboard:

1. A collapsed section, expandable with a twirl-down, the same interaction the
   run table already uses.
2. A countdown to the next tick, visible without expanding the section.
3. The log itself: not exhaustive by default (about 100 lines), a taller,
   scrollable view once expanded, and a "load more" affordance for older
   lines.

## Behavior

### `ghostrail watch` records what it logs (`src/loop/tick-log.ts`, `src/cli/commands.ts`)

- `appendLog(dir, message)` appends one timestamped line to `<dir>/watch.log`
  (this repo's state directory — the same one `control.json` and the lock
  already live in). The file is capped at 5000 lines; once an append pushes it
  past that, it's trimmed back to the most recent 2000, so the file cannot
  grow without bound over a long-running daemon.
- `cmdWatch` wraps the logger it already builds (`makeLogger`) so every `info`
  and `warn` line also reaches `appendLog`, redacted the same way the
  console/stderr copy is. The wrapped logger must be the one the loop deps are
  built with, not a second one made afterwards: the engine narrates through
  `BuildContext.logger`, so a logger `watch` keeps to itself sees only pause,
  resume, and a thrown tick, and the log stays empty for a healthy loop
  (TJ-1682). `prepareLoop` therefore takes an optional logger factory, keyed on
  the state directory it resolves, and `watch` is the only caller that passes
  one. A tick's per-pass result goes through that logger too, rather than
  straight to stdout. `ghostrail run` (one tick, then exit) and a bare
  `respondTick`/`triageTick` are unaffected: only the watch loop persists a
  log, since only the watch loop is what the countdown and this section are
  about.
- Reading it back (`readLog(dir, limit)`) returns the most recent `limit`
  lines, oldest first, plus `total`: how many lines are currently on disk.
  `limit` of `0` returns no lines but still reports `total`; that is what a
  collapsed section's countdown-only fetch asks for.
- Recording is best-effort: a write that fails (a read-only filesystem, a
  directory that vanished) never throws back into the loop.

### `ghostrail watch` records when its next tick is due (`src/loop/next-tick.ts`, `src/cli/commands.ts`)

- `<dir>/next-tick.json` holds the loop's cycle state: `nextTickAt`, epoch
  millis of the next scheduled tick, and `tickStartedAt`, epoch millis of the
  tick running right now, absent when none is.
- `writeNextTickAt(dir, at)` writes `nextTickAt` and no `tickStartedAt`.
  `cmdWatch`'s tick callback writes `Date.now() + intervalMs` to it after every
  tick (whichever passes ran, and whether or not any of them failed), matching
  the loop's own timing: `watchLoop` sleeps `intervalMs` starting from when the
  tick that just ran finishes, not from when it started (see `docs/ticks.md`).
  Ending a tick therefore clears the in-flight marker in the same write.
- `markTickStarted(dir, at)` records `tickStartedAt` at the top of every tick,
  keeping whatever `nextTickAt` was already there so a reader still knows when
  this tick was originally due. A tick that outlasts the interval is the
  ordinary case for an agent-backed repo, not an edge case: without this the
  countdown reaches zero and sits at "due now" for the rest of the run
  (TJ-1683).
- `clearTickStarted(dir)` drops the marker and keeps `nextTickAt`. `cmdWatch`
  calls it once at startup, which is the one moment it can be certain no tick
  of its own is running, so a process killed mid-tick cannot leave the
  dashboard reading "ticking now" forever. A ghostrail whose unit is not
  running is already visible in the state pill.
- `readTickState(dir)` returns both fields, or an empty record when the file is
  absent, unreadable, or malformed — a ghostrail that has never ticked under
  `watch`, or was last run under plain `ghostrail run`. Each field is read
  independently, so a file carrying one valid field and one junk field still
  yields the valid one. `readNextTickAt(dir)` remains, returning just
  `nextTickAt`.
- This is a display convenience, not scheduling data the loop depends on:
  writing it is best-effort, and a failure to write or read it never affects
  a tick.
- Not adjusted while the loop is paused (`ghostrail board`'s pause toggle): a
  paused loop keeps whatever `next-tick.json` said before it was paused, so
  the dashboard's countdown reaches "due now" and stays there rather than
  tracking the pause. The existing state pill already shows that the
  ghostrail is paused; the countdown doesn't need to say it twice. Paused is
  not ticking, so a paused loop never reads "ticking now": `markTickStarted`
  runs inside the tick callback, which a paused loop never reaches.

### The dashboard serves it (`src/dashboard/routes.ts`, `src/dashboard/server.ts`)

- `GET /api/log?path=<ghostrail path>&limit=<n>` returns
  `{ nextTickAt?: number, tickStartedAt?: number, lines: string[], total: number }`
  for the one named ghostrail: the two timestamps from `readTickState`,
  `lines`/`total` from `readLog`, both against the same state directory
  `/api/runs` already resolves (`deps.stateDir`). A field the state does not
  carry is omitted rather than sent as null.
- `limit` is optional; absent, non-numeric, negative, or non-integer all mean
  `0` (lines omitted, `nextTickAt`/`total` still returned — the collapsed
  section's request). A supplied limit is clamped to at most 2000, so a
  malformed or hostile value can't force an unbounded read.
- Any method other than `GET`: 405, `{ error: "use GET" }`. Missing or empty
  `path`: 400, `{ error: ... }`. `path` matching no registered ghostrail: 404,
  `{ error: "no registered ghostrail at that path" }`, the wording the other
  detail routes already use. Behind the same token check every other route
  already has.

### The dashboard renders it (`src/dashboard/page.ts`)

- Each ghostrail's block gains a log section, below its run table, collapsed
  by default. Its header is a twirl-down button (the same interaction and
  markup pattern as a run row's, rotating the same way when opened) plus a
  countdown that is always visible, whether the section is open or not:
  "next tick in Xm Ys", "next tick: due now" once the countdown reaches zero,
  or "next tick: unknown" when `nextTickAt` is absent. A present
  `tickStartedAt` overrides all three and reads "ticking now": a tick is
  running, so what the countdown would say is either wrong or useless.
- The countdown is fetched for every ghostrail on every 10s poll the page
  already does (`limit=0` for a collapsed section, so a ghostrail nobody has
  expanded costs a small JSON reply, not a log dump), and ticks down itself
  every second between polls without re-fetching or re-rendering anything
  else on the page.
- Expanding the section fetches the log with `limit=100` and renders it in a
  scrollable panel (its own `max-height` and `overflow-y: auto`, taller than a
  run's detail panel, which has none) — plain text, one line per log line,
  oldest first. A ghostrail with no lines yet reads "no log yet".
- A "load more" control appears under the panel exactly when the server
  reports more lines exist than are currently shown (`total` > the number of
  lines shown). Clicking it raises the section's requested limit by 100 and
  re-fetches; there is no separate incremental-append path, since re-fetching
  the larger tail is simpler and the log is capped, not huge.
- Expansion state, and how many lines a section has asked for, both survive
  the 10s poll's re-render, the same way an expanded run row already does.

## Unaffected

- `ghostrail run`, and a `respond`/`triage` pass run outside `watch`: none of
  them writes to `watch.log` or `next-tick.json`. Only `cmdWatch` — which is
  also what the `start`-installed systemd unit runs — does.
- `/api/ghostrails`, `collectViews`, and `GhostrailView`: unchanged. The
  countdown and the log are their own route, not folded into the listing
  response, so nothing about the existing listing's shape or its tests
  changes.
- The board (`ghostrail board`, `src/board/*`): no log section. The issue is
  scoped to the cross-ghostrail dashboard, which is where "next tick" as a
  single, per-ghostrail concept lives; the board is a single-repo view where
  an operator watching it is presumably already reading its terminal or
  `journalctl`.
- Run history, PR status, artifacts, and every existing dashboard route:
  unchanged in shape and behavior.
- Token authentication and the non-loopback bind rule: `/api/log` is gated
  exactly like every existing route.

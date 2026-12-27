# Spec: recurring issues via a recurrence hashtag (TJ-1599)

Source of intent: TJ-1599. Written before the implementation.

> Note: extended by `specs/recurring-child-sub-issues.spec.md` (TJ-2373), which spawns an idempotent per-cycle child sub-issue on trackers that support sub-issues (`LinearSource`, `GitHubIssuesSource`) while keeping single-issue cycle-tagged branches as the fallback when sub-issues are unavailable.

## Problem

Today an issue the factory picks up runs at most once: on a `done` outcome
the item stays claimed (assigned to the bot, "In Progress") with an open PR,
and never re-enters the eligible pool on its own. That is right for a
one-shot task, but wrong for standing work such as a weekly research report
or a periodic pull of external data, where the prompt never changes but the
data does, and the point is that it runs again on a schedule regardless of
whether anyone has merged the previous PR.

There is no way to say "run this one every week" today, short of a human
manually resetting the issue by hand each time.

## Behavior

- **Tagging.** A recurrence is declared with a hashtag anywhere in the
  issue's title or description: `#daily`, `#weekly`, or `#monthly`. For
  schedules the three canned words don't cover, `#every-<n><unit>` gives
  cron-like flexibility, where `<unit>` is `h` (hours), `d` (days), or `w`
  (weeks) — e.g. `#every-3d` for every three days. Matching is
  case-insensitive and requires a word boundary immediately after the tag,
  so `#dailymeeting` does not match `#daily`, and `#every-0d` (a
  non-positive amount) does not match at all. An issue with no such tag is
  unaffected by everything below.
- **Scheduling on completion.** When a recurring item's outcome is `done`
  (whatever the gate/PR configuration), the engine, after the normal `done`
  routing has run, posts a tracker comment recording when the item becomes
  eligible again (`now + interval`) and returns the item to the eligible
  pool via `source.reset` — the same port call failure handling already uses
  to release a claim. No other outcome (`noop`, `blocked`, `failed`,
  `skipped`) triggers this: a noop or blocked recurring item is still handed
  to a human exactly as before, and a failed run is retried on the very next
  tick like any other failure, not delayed by its interval.
- **Gating re-discovery.** Before slicing the eligible list to
  `maxItemsPerRun`, the engine drops any eligible item that (a) carries a
  recurrence tag and (b) has a recorded "next eligible" comment whose
  timestamp is still in the future. An item with a recurrence tag but no
  such comment yet (it has never completed a recurring run) is due
  immediately, exactly like a non-recurring item. Fetching comments to check
  this only happens for items that parse as recurring, so a non-recurring
  factory's discovery cost is unchanged.
- **A branch per cycle.** A branch name is derived from the item id and
  title, so without help every cycle of a recurring item would reuse one
  branch. The engine always branches fresh from the base, so cycle 2 would
  diverge from what cycle 1 pushed, and the publisher refuses to force-push
  over a branch that still has an open PR. That would fail every cycle whose
  predecessor is unmerged, which is precisely the case this feature exists to
  serve. So a recurring item's branch carries a tag naming its cycle, taken
  from the "next eligible" timestamp that made the item due and formatted
  `YYYYMMDD-HHMM`. That timestamp only changes on a `done` outcome, so every
  attempt at one cycle (retries included) shares a branch and keeps the
  existing force-push recovery, while the next cycle gets a branch of its own.
  A non-recurring item, and a recurring item's first cycle (no marker yet),
  carry no tag and keep exactly the branch name they have today.

- **Recording the schedule.** The "next eligible" timestamp is carried as a
  machine-readable marker (`<!-- ghostrail:recur next=<ISO-8601> -->`)
  inside the comment body, the same hidden-marker technique
  `GHOSTRAIL_MARKER` already uses so the respond pass ignores it. When more
  than one such marker exists on an item (multiple past cycles), the latest
  one wins.

## Unaffected

- Non-recurring issues: no hashtag in the title or description means the
  recurrence parser returns nothing, and every behavior above is skipped —
  no extra comment, no extra `listComments` call from the recurrence gate
  itself, no change to `done` routing. (`writeCommentThread` still calls
  `listComments` for every item, recurring or not, to stage its comment
  thread into the workspace — that call is unrelated to recurrence.)
- `noop`, `blocked`, `failed`, and `skipped` outcomes, for both recurring and
  non-recurring items: their existing comment/reassign/reset behavior in
  `route` is untouched.
- The `Source` port surface: no new method is added. Recurrence reuses
  `listComments`, `comment`, and `reset`, all of which already exist for
  other reasons.
- Config schema and `ghostrail.toml`: a recurrence is declared per-issue in
  the tracker text, not in factory config.

# Spec: back off and give up on a failing item (TJ-1573)

Source of intent: TJ-1573, and the TJ-1539 run it was observed on (a gate
failure that reset the item, which became eligible again immediately, ready
to be retried at full agent cost on the very next tick — the loop was only
stopped by the unrelated stale-branch bug in TJ-1564). Written before the
implementation.

## Problem

An outcome of `failed` calls `source.reset(item)` (`src/loop/engine.ts`),
which returns the item to exactly the state that made it eligible.
Eligibility is a tracker query (state, label, assignee); nothing in it can
express "and has not already failed three times". The run store records every
attempt, but discovery never reads it. An item that cannot succeed is
therefore retried every tick, forever, at the full price of a real agent run
each time.

## Behavior

Backoff and give-up are decided at discovery time, in `runTick`, before an
item is claimed — reading the run store's existing history for that item
rather than adding new bookkeeping to track it.

- **The unit of memory is the failure streak**: an item's run rows, most
  recent first, up to (not including) the first row whose state is not
  `"failed"`. A row with no state at all (a crash that never folded an
  outcome) also ends the streak — unknown is not a counted failure. This is
  what makes the count self-clearing: a `done`, `blocked`, `noop`, or
  `abandoned` row breaks the streak, so anything that happened before it does
  not count towards a future failure allowance.
- **Two independent counters.** Every `"failed"` row carries a `failureKind`,
  `"persistent"` or `"transient"`:
  - `"persistent"` — a red gate, or the agent itself reporting `status:
    "failed"` for a reason other than a timeout. The agent's own change was
    wrong; a retry is likely to reproduce the same wrong change.
  - `"transient"` — an error thrown outside the agent's own work
    (provisioning, workspace staging, or any other unexpected port failure)
    or an agent timeout. This may be flakiness rather than a real dead end.
  - The two are counted, backed off, and capped separately, so a run of
    transient flakes cannot spend down the allowance a genuine dead end
    needs, and a genuine dead end cannot hide behind the allowance meant for
    flakes.
- **Backoff.** While neither counter has reached its cap, the item's next
  eligible time is `lastFailure.finishedAt + backoff`, where `backoff` is
  `retry_backoff * 2^(streakLength - 1)`, capped at `retry_backoff_cap`. An
  item whose next eligible time is still in the future this tick is left
  alone entirely: not claimed, not commented on, not counted against
  `max_items_per_run`. Because discovery runs once per tick, the tick
  interval is a hard floor under this regardless of what the computed backoff
  says.
- **Give-up.** Once `persistentFailures >= max_failures` OR
  `transientFailures >= max_transient_failures`, the item is claimed just
  long enough to say why (one comment, one `reassignToHuman`) — no agent run,
  no gate, no cost — and is not retried automatically. This is the same pair
  of calls the `blocked`/`noop` outcomes already use, reused rather than
  adding a new one: `claim` moves the item out of the tracker state that made
  it eligible, and `reassignToHuman` hands it to whoever held it before the
  bot. Recorded to the run store as its own run, state `"abandoned"`, so it
  renders on the board like any other run and a human does not have to read
  the journal to learn why an item stopped moving.
- **Give-up is not a dead end.** Because it is recorded as a normal run row
  with a non-`"failed"` state, it ends the failure streak. If a human moves
  the item back into the eligible pool later, discovery finds the
  `"abandoned"` row as the item's most recent one, the streak is empty, and
  the item is claimed fresh — the count truly clears, not just resets after a
  success.
- **No history reader, no memory.** `LoopDeps.history` is optional; when it
  is absent, every eligible item is treated as `"ready"`, exactly the
  pre-TJ-1573 behavior. This keeps `runTick` usable in a context (e.g. a test)
  that wires no run store, and makes the feature strictly additive.
- **Guardrails** (`[guardrails]`, all optional, defaults shown):
  `max_failures = 3`, `max_transient_failures = 5`, `retry_backoff = "10m"`,
  `retry_backoff_cap = "4h"`.

## Unaffected

`blocked` and `noop` routing: still comment + `reassignToHuman`, still never
call `reset`, and are not part of the failure streak's `"failed"` count (a
row in either state ends the streak, same as `"done"`).

`max_items_per_run` and the per-tick cost budget: give-ups are cheap tracker
mutations processed unconditionally, before the ready list is sliced, so they
never compete with real runs for either cap.

Everything about how a `"failed"` row is produced today (comment, then
`reset`) is unchanged; this only adds a `failureKind` alongside it and a
discovery-time check in front of the claim.

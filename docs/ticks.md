# How a tick works

A tick is the unit of work ghostrail does: discover what's eligible, take a
bounded batch of it, run each item through the agent and the gate, and open
PRs for what succeeds. Every guardrail in `[guardrails]` bounds some part of
that sequence. This page walks the sequence once, then works through the
levers and the ways they interact, including the combinations that quietly do
nothing.

## What triggers a tick

Three commands all call the same `runTick`. They differ only in how often it
runs.

| Command | Cadence | Default interval |
| --- | --- | --- |
| `ghostrail run` | one tick, then exits | n/a |
| `ghostrail watch --interval <dur>` | loops in the foreground until interrupted | `60s` |
| `ghostrail start --interval <dur>` | installs a systemd unit that runs `watch` | `5m` |

The interval is the gap between ticks, not a deadline for one. `watchLoop`
sleeps `intervalMs` only after a tick finishes (`watchLoop` in
`src/loop/watch.ts`), so a
tick that runs long pushes the next one out by however long it took.
`watch --interval 60s` against items that take 40 minutes still runs one tick
at a time, 60 seconds apart, measured from each tick's end, not its start.

## The lock

Before a tick touches anything, `runTick` takes a `FileLock`
(`src/loop/engine.ts`),
held for up to `claim_ttl` (default `2h`). The lock file lives in this repo's
state directory, keyed by repo identity (`<XDG_STATE_HOME or ~/.local/state>/ghostrail/repos/<repo-key>/lock`
by default, or under `$GHOSTRAIL_HOME/state` if that's set), so two clones of
the same repo share one lock instead of racing each other. (A `.factory/lock`
inside the checkout is the legacy location from earlier versions; it's migrated
automatically the first time a newer ghostrail runs there.)

If another tick already holds the lock, this one logs a warning and returns
immediately, having claimed nothing and spent nothing. This is what keeps a
60-second `watch` interval from stacking up overlapping runs when a tick takes
longer than the interval: the next tick finds the lock held and skips.

## Store retention and maintenance

Ghostrail prunes old run rows, event log entries, and artifacts from the repo's
state directory in three places:

- **During `ghostrail watch`**: periodic maintenance prunes merged branches and
  runs store retention after non-idle ticks or every 15 minutes.
- **At the end of `ghostrail run`**: after merged-branch pruning, `ghostrail run`
  opportunistically runs `[retention]` pruning (gated by `[retention].enabled`
  and a lightweight throttle marker in the repo's state directory so frequent
  runs stay fast).
- **Via `ghostrail maintain`**: runs both merged-branch pruning and `[retention]`
  pruning under the repo's global lock. Supports `--dry-run` and `--json`. Use
  this in cron, launchd, or container-based schedules (`docker exec`) that do
  not run `ghostrail watch`.

By default, runs, events, and artifacts older than `30d` are pruned and total
artifacts are capped at 256 MiB (`268435456` bytes). Configure or disable
pruning in `ghostrail.toml` with `[retention]`:

```toml
[retention]
enabled = true                 # set false to disable automatic pruning
runs = "30d"                   # duration (e.g. "90d") or "off" / "unlimited"
events = "30d"                 # duration or "off" / "unlimited"
artifacts = "30d"              # duration or "off" / "unlimited"
max_artifact_bytes = 268435456 # positive integer, 0, or "unlimited"
```

## How work is picked up

Once the lock is acquired, `runTick` (`src/loop/engine.ts`) does four things
in order:

1. `source.listEligible()` asks the tracker for everything matching
   `[source].eligible` (state, label, assignee, and optionally `project`).
   For the Linear source this is not a straight passthrough: a matching issue
   that has children is treated as an epic, and its children become the
   candidates instead of the epic itself, with any child still blocked by an
   unfinished `blocks` dependency held back. See
   [`specs/epic-dependencies.spec.md`](../specs/epic-dependencies.spec.md).
2. `eligible.slice(0, maxItemsPerRun)` takes the front of that list for this
   tick. Whatever doesn't fit waits for the next one.
3. `mapWithConcurrency(items, concurrency, runItem)` runs the batch with at
   most `concurrency` items in flight.
4. For each item, before it's claimed: if the tick's run budget is already
   exhausted, the item is skipped and left in Todo for a later tick.
   Otherwise it's claimed, given an isolated workspace, run through the
   agent, gated, and routed to a PR, back to a human, or reset.

The budget check in step 4 happens *before* the claim, on purpose (see the
comment above the budget check in `runItem`, `src/loop/engine.ts`): an item
left in Todo needs no rollback, where one claimed and abandoned has to be
reset, and a reset that fails leaves the item assigned to a bot that isn't
working it. The cost of checking
early is that the cap bounds what is **started**, not what **finishes** (see
[overrun past the cap](#6-overrun-past-the-cap) below).

## The levers

| Key | Bounds | Default |
| --- | --- | --- |
| `max_items_per_run` | how many items a tick takes off the queue | `3` |
| `concurrency` | how many of those run at the same time | `1` |
| `budget_usd_per_item` | hard per-item agent spend, and the assumed charge for a run that reports no cost | `3` |
| `max_cost_usd_per_run` | total spend for the whole tick, shared by every worker | `5` |
| `timeout` | per-item wall clock | `30m` |
| `claim_ttl` | local `FileLock` TTL (does not expire Linear tracker claims automatically) | `2h` |
| `[source].eligible` | what qualifies as work at all | n/a |

Both budget keys also accept the string `"unlimited"` instead of a number,
which disables that cap entirely. With `budget_usd_per_item = "unlimited"`,
an item that reports no cost is charged `$0` rather than the per-item budget,
so the run-total accounting below no longer holds; the tick logs which cap is
uncapped.

None of these act alone. The examples below show the interactions that
matter in practice.

## Examples

### 1. The sequential default

10 items eligible, `max_items_per_run = 3`, `concurrency = 1` (the defaults).
Each tick takes 3, runs them one after another, and leaves the rest for next
time:

- Tick 1: takes items 1-3, runs them in sequence, 7 remain eligible.
- Tick 2: takes items 4-6, runs them in sequence, 4 remain eligible.
- Tick 3: takes items 7-9, runs them in sequence, 1 remains eligible.
- Tick 4: takes item 10, runs it, queue is drained.

Draining 10 items at the defaults takes 4 ticks, and each tick's wall clock
is roughly the sum of its items' run times, since only one runs at once.

### 2. Fanning out

Same 10 items, same `max_items_per_run = 3`, but `concurrency = 3`:

```toml
[guardrails]
max_items_per_run = 3
concurrency = 3
```

A tick still takes 3 items, but now runs all 3 at once. Wall clock for the
tick is roughly the slowest of the three, not their sum. `max_items_per_run`
still controls how many items a tick takes on; `concurrency` only controls
how many of those run in parallel.

### 3. Concurrency clipped by batch size

```toml
[guardrails]
max_items_per_run = 2
concurrency = 3
```

Only 2 workers ever start. `mapWithConcurrency` sizes its worker pool as
`Math.min(cap, items.length)` (`src/loop/concurrency.ts`), and a tick never
has more than `max_items_per_run` items to hand out. `concurrency = 3` here
is not wrong, just wasted: raise `max_items_per_run` to at least 3 for the
third worker to have anything to do.

This isn't hypothetical. This exact combination shipped for a while in this
repo's own `ghostrail.toml`: `max_items_per_run = 2` alongside
`concurrency = 3`, silently capping the batch at 2 concurrent runs no matter
how the concurrency knob was set. It was corrected by raising
`max_items_per_run` to match.

### 4. The run cap starving the batch

This is the interaction most worth knowing about, because it fails silently:
nothing errors, the tick just does far less than the config implies.

```toml
[guardrails]
budget_usd_per_item = 50
max_cost_usd_per_run = 5   # left at the default
```

The run budget is checked before every claim (see [how work is picked
up](#how-work-is-picked-up)). The first item is charged against a $5
ceiling; the moment its cost reaches or exceeds $5, the budget is exhausted.
Every remaining item in the batch is skipped with a log line like:

```text
item-2: run budget of $5 reached ($5.00 spent), leaving it for the next tick
```

Concurrency doesn't help here: there's nothing left to fan out once the cap
is already spent. A `concurrency = 3` config effectively runs 1 item per
tick, because the second and third worker never get past the budget check.

**The fix**: size `max_cost_usd_per_run` to what a full batch could actually
cost, roughly `concurrency x budget_usd_per_item`:

```toml
[guardrails]
budget_usd_per_item = 50
max_cost_usd_per_run = 150   # concurrency (3) x budget_usd_per_item (50)
concurrency = 3
```

If `budget_usd_per_item` goes up, `max_cost_usd_per_run` has to move with
it, or the run cap quietly becomes the real limit on batch size instead of
`max_items_per_run` and `concurrency`.

### 5. Unmeasured runs

An agent run that reports no cost isn't charged $0. It's charged the full
`budget_usd_per_item`, on the assumption that the run could have spent up to
its own cap (`createRunBudget` in `src/loop/budget.ts`). Charging zero would
let an
unmeasured run silently disable the cap; charging the per-item ceiling keeps
the cap honest at the cost of being pessimistic.

When this happens, the tick logs a warning once, after the batch finishes:

```text
2 run(s) reported no cost and were charged the per-item budget; the $100.00
total is an upper bound, not a measurement
```

The practical effect: a generous `budget_usd_per_item` set for a worst-case
item eats a run cap much faster than expected if runs routinely report no
cost, because every one of them is charged the ceiling rather than what it
actually spent.

The one exception is `budget_usd_per_item = "unlimited"`: with no per-item
ceiling left to assume, an unmeasured run is charged `$0` and contributes
nothing toward `max_cost_usd_per_run`. It is still counted in the warning
above, so the count can exceed what the total reflects.

### 6. Overrun past the cap

```toml
[guardrails]
concurrency = 3
budget_usd_per_item = 10
max_cost_usd_per_run = 20
```

The budget check gates *starting* an item, not *finishing* one. If 3 items
are already in flight when the shared budget crosses the cap mid-run, all 3
finish anyway; nothing stops them partway through. The worst case for a
single tick is roughly:

```text
cap + (concurrency - 1) x budget_usd_per_item
```

For the numbers above: `$20 + (3 - 1) x $10 = $40`, twice the configured
cap, if all three items in flight spend their full per-item budget. This
isn't a bug to work around so much as a property to size for: pick
`max_cost_usd_per_run` expecting the real ceiling per tick to be higher than
the number you wrote, by up to `(concurrency - 1) x budget_usd_per_item`.

### 7. Interval vs tick duration

```bash
ghostrail watch --interval 60s
```

against items that take 40 minutes each. Ticks never overlap: the lock plus
the post-tick sleep mean the next tick starts about a minute after the last
one *ends*, not a minute after it *started*. A short `--interval` on a
config with long-running items doesn't parallelize anything or shorten the
gap between ticks below however long a tick actually takes; it just means
ghostrail checks in again quickly once the current tick is done.

### 8. Nothing eligible

A tick where `source.listEligible()` returns nothing: no claim happens, no
budget is spent, and the tick exits clean. This is the common case for a
`ghostrail start` service running on its default 5-minute interval against a
tracker that isn't producing new eligible work every 5 minutes. Most ticks
do nothing, and that's the expected steady state, not a problem to fix.

## Summary

- `max_items_per_run` and `concurrency` together set batch size and
  parallelism; `concurrency` beyond the batch size (example 3) buys nothing.
- `budget_usd_per_item` and `max_cost_usd_per_run` together set spend;
  `max_cost_usd_per_run` set for a batch of 1 while `concurrency` is higher
  (example 4) silently shrinks the batch, and unmeasured runs (example 5)
  make the same run cap disappear faster than the reported cost suggests.
- The run cap is a starting limit, not a finishing one (example 6), so the
  real ceiling per tick can run past the configured number by up to
  `(concurrency - 1) x budget_usd_per_item`.
- `--interval` paces ticks, not items within a tick; it can't make a tick
  finish faster than its slowest item (example 7).

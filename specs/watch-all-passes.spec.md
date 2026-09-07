# Spec: `watch` ticks respond and triage too (TJ-1664)

Source of intent: TJ-1664. Written before the implementation.

## Problem

`ghostrail watch` ticks the fix queue and nothing else, and `ghostrail start`
installs a user service that runs exactly that. So on a machine set up the
documented way, `respond` and `triage` never run: a review comment is never
folded back into its branch, a `resolve conflicts and merge` comment is never
acted on, and an issue in the triage queue is never decomposed, unless a human
remembers to run those commands by hand.

The help text has been honest about it ("ticks the fix queue only: respond and
triage still need their own schedule"), but nothing provides that schedule.
`watch` exists to be the built-in alternative to cron, and it only covers a
third of the factory.

## Behavior

### One loop, three passes

`watch` keeps its single loop, its single `--interval`, its single abort
signal, and its single pause control. Every base tick it runs the fix queue,
exactly as it does today. On the same tick it also runs any other pass that is
**due**, in a fixed order: fix, then respond, then triage.

Sequential within a tick, deliberately. The fix loop and triage each take the
same global lock, so running them concurrently would mean one of them logging
"another tick holds the lock; skipping" on most ticks. Running them one after
another means each gets the lock and does its work.

### When a pass is due

Each schedulable pass has its own interval, independent of the base
`--interval`:

- `[respond].every`, default `"5m"`. Respond exists to answer a human who is
  waiting, so it runs often.
- `[triage].every`, default `"30m"`. Decomposing an issue is not urgent and
  costs an agent run, so it runs rarely.

Both accept any duration string the rest of the config accepts (`"90s"`,
`"5m"`, `"1h"`) plus the literal `"off"`, which disables scheduling that pass
under `watch` without removing the section (the command still works by hand).

A pass is scheduled at all only when its config section is present:
`[respond]` for respond, `[triage]` for triage. Absent section, nothing to
schedule, no behavior change for a config that has neither. Respond in
particular needs its own prompt to work correctly, and the section is where
that prompt lives.

`duePasses({ now, intervals, lastRunAt })` decides, and is pure:

- `fix` is always in the result. It runs on every base tick, which is what
  `watch` does today and what `--interval` has always meant.
- A pass with no interval (absent section, or `"off"`) is never in the result.
- A pass that has never run is due. So the first tick after `watch` starts runs
  every configured pass, and a comment left while the machine was off is picked
  up on startup rather than one interval later.
- Otherwise a pass is due when `now - lastRunAt >= intervalMs`.

`lastRunAt` is stamped when a pass **finishes**, not when it starts, so a pass
that takes longer than its own interval does not immediately re-run. It lives
in memory for the life of the `watch` process: a restart re-runs every pass
once, which is the same as the never-run case and is the behavior a human
restarting a daemon expects.

### Failure isolation

A pass that throws is logged and does not stop the tick: the remaining passes
still run, and the loop survives to the next tick. This is the rule `watchLoop`
already applies to a whole tick, applied per pass, because one broken tracker
call must not silently disable the other two passes.

A pass that throws still stamps `lastRunAt`. Otherwise a pass that fails fast
would retry on every base tick, which for an agent-backed pass means spending
money on a loop.

### Output

Each pass that runs prints its own result JSON, the same shape the standalone
command prints, prefixed by the pass name so a `watch` log says which pass
produced which block.

`ghostrail start` needs no change: it installs a service that runs `watch`, so
it picks all of this up. The help text for both `watch` and `start` loses the
"ticks the fix queue only" caveat and gains the intervals.

## Sequencing

TJ-1667 lands first. Scheduling respond unattended while its ignore list is
empty means an agent run per open PR against a bot's linkback comment, with
nobody watching.

## Unaffected

- `ghostrail run`, and a single `--max-ticks` run.
- The standalone `ghostrail respond` and `ghostrail triage` commands.
- The pause control, the global lock, and the guardrails. Each pass keeps
  applying its own.

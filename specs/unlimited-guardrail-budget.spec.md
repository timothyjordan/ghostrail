# Spec: let `budget_usd_per_item` and `max_cost_usd_per_run` be unlimited

Source of intent: TJ-1581. Written before the code.

## Problem

There is no way to express "no spending limit" for either budget guardrail.
Both keys go through `Ctx.positiveNumber`, which rejects `0`, negative
numbers, and TOML `inf` (fails `Number.isFinite`), and treats an omitted key
as "fall back to the default", which is a limit, not the absence of one. A
user who tries any of these gets a validation error and a silent fallback to
a *lower* number than intended.

The engine already has an unlimited path: `createRunBudget`'s cap is disabled
whenever `capUsd` is not a positive finite number, and `exhausted()` then
never fires. That path exists only as the harmless reading of an impossible
value; nothing in config can reach it deliberately.

## Behavior

- `guardrails.budget_usd_per_item` and `guardrails.max_cost_usd_per_run` each
  accept the literal string `"unlimited"` in TOML, in addition to a number
  greater than `0`. Both are typed `number | "unlimited"` after parsing.
- A new `Ctx.positiveNumberOrUnlimited` helper, used for both keys, mirrors
  `positiveNumber`: `"unlimited"` returns `"unlimited"`; a positive finite
  number returns that number; anything else (`0`, a negative number, `inf`,
  `NaN`, a non-number, any other string) records the same validation error at
  the key's path and falls back to the key's default. Omitting the key still
  falls back to the default, unchanged.
- `max_cost_usd_per_run = "unlimited"` makes `createRunBudget`'s
  `exhausted()` permanently false for that tick, whatever is charged. No item
  is ever left unclaimed for run-budget reasons.
- `budget_usd_per_item = "unlimited"` means the agent is run with no
  `--max-budget-usd` flag at all, not a very large one.
- **The unmeasured-run charge, decided:** when `budget_usd_per_item` is
  `"unlimited"`, a run that reports no cost is charged `$0`, not an
  arbitrary number, and is still counted by `unmeasured()`. There is no
  longer an upper bound to assume once the per-item budget itself is
  unbounded, so `$0` is the only value that is not a guess.

  This has a documented consequence: if `max_cost_usd_per_run` is a finite
  number while `budget_usd_per_item` is `"unlimited"`, a run that reports no
  cost contributes nothing toward that finite run cap. This is an accepted
  gap, not a bug — the alternative (assuming some arbitrary large number)
  would be worse, and an operator who wants the run cap to stay meaningful
  against unmeasured runs should keep `budget_usd_per_item` finite.
- A tick where either guardrail is `"unlimited"` logs it plainly (once, at
  the start of the tick, at warn level) so an uncapped run is never a silent
  surprise to someone reading the log.

## Unaffected

- The defaults (`budget_usd_per_item = 3`, `max_cost_usd_per_run = 5`) are
  unchanged; `"unlimited"` is opt-in.
- Rejection of `0`, negative numbers, `inf`, `NaN`, and non-numeric,
  non-`"unlimited"` strings is unchanged: each still yields a validation
  error and a fallback to the default.
- The run cap still only bounds what is *started*, not what is *finished*:
  with concurrency above 1, real spend can still exceed a finite cap while
  items already in flight complete. `"unlimited"` just removes the cap
  entirely rather than changing this trade-off.
- `budget_usd_per_item`'s role as the per-item `--max-budget-usd` ceiling is
  unaffected for any finite value; only the `"unlimited"` case changes what
  is passed to the CLI.

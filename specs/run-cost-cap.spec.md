# Spec: measure what a run costs, and make the per-run cap mean something

Source of intent: TJ-1570, and the concurrency investigation that found it.
Written before the code.

## Problem

`max_cost_usd_per_run` is declared, parsed, documented in the example config,
and read by nothing. There is no per-tick spending ceiling at all.

It could not be enforced even if something tried, because cost is never
captured. `claude -p --output-format json` reports `total_cost_usd` in its
envelope, the same envelope already parsed for the `result` field.
`AgentOutcome` has nowhere to put it, `agent_finished` is emitted with `status`
alone despite the event already declaring `costUsd`, and a run row's `costUsd`
is therefore always undefined.

The only real ceiling is `budget_usd_per_item`, and ghostrail does not apply it
either: it is handed to the CLI as `--max-budget-usd`. At `concurrency = 1` that
doubles as a tick ceiling, since one item runs at a time. Raising concurrency
removes even that.

## Public surface

```ts
export function costFromJson(stdout: string): number | undefined;

export interface RunBudget {
  exhausted(): boolean;
  charge(costUsd: number | undefined): void;
  spentUsd(): number;
  unmeasured(): number;
}

export function createRunBudget(capUsd: BudgetUsd, assumedUsd: BudgetUsd): RunBudget;
```

`BudgetUsd = number | "unlimited"`. The `"unlimited"` case is specified in
[unlimited-guardrail-budget.spec.md](./unlimited-guardrail-budget.spec.md);
everything below still governs the numeric case.

## `costFromJson`

The `total_cost_usd` of the agent's output envelope, or undefined.

Mirrors `resultFromJson`, deliberately and in the same file: both read one field
out of the same envelope, and two different parsers for one payload would drift.
So it tries the whole text first (`--output-format json`), then the last
non-empty line (`stream-json`, which is JSONL and puts the final envelope last).

- Returns the number when `total_cost_usd` is a finite number, including `0`. A
  run that genuinely cost nothing reported a cost; that is different from a run
  that reported none, and the two must not collapse.
- Returns undefined when the field is absent, is not a number, or is `NaN` or
  infinite. A non-finite cost poisons every sum it enters, so it is treated as
  not knowing rather than as a value.
- Returns undefined for a negative cost. Nothing costs less than nothing, and
  accepting one would let a single run refund the budget.
- Never throws. Unparseable output is a missing cost, not an error: the agent's
  work still happened, and failing the run over its accounting would be worse
  than not knowing what it spent.

## `createRunBudget`

Tracks what one tick has spent and answers whether to start another item.

- **`exhausted()`** is true once `spentUsd()` reaches `capUsd`. At or over, not
  strictly over: a cap of 5 that permits starting work at exactly 5 spent is not
  a cap.
- **`charge(costUsd)`** adds a reported cost. An **undefined** cost is charged
  `assumedUsd` instead of nothing, and counted by `unmeasured()`.

  Charging the assumption is the whole point. Charging zero would mean an agent
  that reports no cost silently disables the cap, which is the failure mode
  worth avoiding: a guardrail that quietly stops guarding is worse than one that
  is absent, because the operator believes it is there. `assumedUsd` is the
  caller's per-item budget, which the CLI already enforces with
  `--max-budget-usd`, so it is the most the run could have cost. Assuming the
  known upper bound is the conservative direction, and the only one that keeps
  the cap honest.

  A cost that is negative, `NaN`, or infinite is treated as undefined, for the
  same reason `costFromJson` refuses to return one.
- **`spentUsd()`** is the running total, assumptions included.
- **`unmeasured()`** counts the runs charged by assumption, so a caller can say
  so rather than presenting a guess as a measurement.

A `capUsd` that is not a positive finite number disables the cap:
`exhausted()` stays false however much is charged. Config validation already
rejects those, so this is the harmless reading of an impossible value, chosen
over halting a tick that had real work to do.

Charging is monotonic. `spentUsd()` never decreases, and once `exhausted()` is
true it stays true.


## Acceptance criteria

- `costFromJson` returns the `total_cost_usd` of the envelope when it is a
  finite number of zero or more.
- `costFromJson` returns undefined when the field is absent, not a number,
  `NaN`, infinite, or negative.
- `costFromJson` never throws, for any input string.
- `createRunBudget(cap, assumed).exhausted()` is false before anything is
  charged, whenever `cap` is a positive finite number.
- `exhausted()` becomes true once the total charged reaches `cap`, including
  when it lands exactly on it.
- `charge(undefined)` adds `assumed` to the total and increments `unmeasured()`.

## Must

- Read the whole text as JSON first, and fall back to the last non-empty line.
- Treat a cost of exactly `0` as a reported cost, not as a missing one.
- Charge a negative, `NaN`, or infinite cost as if it were undefined, counting
  it in `unmeasured()`.
- Keep `spentUsd()` monotonic: it never decreases across any sequence of
  charges.
- Keep `exhausted()` sticky: once true, no further charge makes it false.
- Start `spentUsd()` and `unmeasured()` at zero.
- Give each budget from `createRunBudget` its own independent state.

## Must not

- Must not throw from `costFromJson`, `charge`, `exhausted`, `spentUsd`, or
  `unmeasured`, for any input.
- Must not let a `capUsd` that is zero, negative, `NaN`, or infinite ever make
  `exhausted()` true, however much is charged.
- Must not count a measured cost in `unmeasured()`.
- Must not treat a missing cost as zero.

## Behavior

- `costFromJson` reads only `total_cost_usd`; no other field affects its answer.
- An `assumedUsd` that is not a finite number of zero or more contributes
  nothing to the total, but still counts in `unmeasured()`.

## Enforcement in a tick

The cap is checked **before claiming** an item. Over the cap, the item is left
untouched in Todo, unassigned, and reported as `skipped`. Nothing is
half-started, and an unclaimed item needs no rollback, which is what makes this
safe when several items are in flight.

Cost is charged after the agent returns, whatever the outcome. A failed or
timed-out run still spent money, and a cap that only counted successes would be
easiest to overrun exactly when things are going wrong.

**The cap bounds what is started, not what is finished.** With concurrency N, up
to N items can already be in flight when the cap is crossed, so real spend can
exceed it by roughly their remaining budgets. This is inherent to checking
before a claim, it is the right trade against half-started work, and it is
stated wherever the option is configured rather than discovered later.

## Unaffected

`budget_usd_per_item` keeps going to the CLI as `--max-budget-usd`. This adds a
tick-level ceiling; it does not move the per-item one.

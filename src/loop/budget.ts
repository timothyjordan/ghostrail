/**
 * What a tick has spent, and whether it may start another item.
 *
 * Separate from the engine and free of I/O, because the interesting part is the
 * arithmetic and the decision about an unmeasured run, and both should be
 * checkable without a tracker, a backend, or an agent.
 */
export interface RunBudget {
  /** True once the cap is reached. Checked before claiming, never mid-item. */
  exhausted(): boolean;
  /** Record one item's cost. An unreported cost is charged the assumption. */
  charge(costUsd: number | undefined): void;
  /** The running total, assumptions included. */
  spentUsd(): number;
  /** How many runs were charged by assumption rather than measured. */
  unmeasured(): number;
}

/** A cost we can add up: a finite, non-negative number. */
function usable(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

/**
 * A per-tick spending ceiling.
 *
 * `assumedUsd` is what an unreported cost is charged. Charging zero instead
 * would let an agent that reports no cost silently disable the cap, which is
 * the failure worth designing against: a guardrail that quietly stops guarding
 * is worse than an absent one, because the operator believes it is there. The
 * caller passes its per-item budget, which the CLI already enforces with
 * `--max-budget-usd`, so the assumption is the most the run could have cost.
 * Assuming the known upper bound is the conservative direction, and the only
 * one that keeps the cap honest.
 *
 * A `capUsd` that is not a positive finite number disables the cap rather than
 * halting a tick that had real work to do. Config validation already rejects
 * those, so this is only the harmless reading of an impossible value.
 */
export function createRunBudget(capUsd: number, assumedUsd: number): RunBudget {
  const cap = usable(capUsd) && capUsd > 0 ? capUsd : undefined;
  const assumed = usable(assumedUsd) ? assumedUsd : 0;
  let spent = 0;
  let assumedRuns = 0;

  return {
    // At the cap, not past it: a cap of 5 that still starts work with 5 spent
    // is not a cap.
    exhausted: () => cap !== undefined && spent >= cap,
    charge: (costUsd) => {
      if (usable(costUsd)) {
        spent += costUsd;
        return;
      }
      spent += assumed;
      assumedRuns += 1;
    },
    spentUsd: () => spent,
    unmeasured: () => assumedRuns,
  };
}

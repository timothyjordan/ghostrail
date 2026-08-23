import type { BackendKind, GhostrailConfig } from "../config/schema.js";

/**
 * What raising `concurrency` costs, on the backend you actually have.
 *
 * Not a gate. Six concurrent `git worktree add -B` calls against one repo were
 * tried before any of this was written, and all six succeeded: git is not the
 * constraint, so refusing would be the tool overruling someone who knows their
 * own setup. What is worth saying is what concurrent runs share, which depends
 * on the backend and on whether the factory owns its clone.
 */

/**
 * Backends that give each run its own filesystem by cloning into it.
 *
 * Listed by what they do rather than by excluding `local-worktree`, so a
 * backend added later does not silently inherit a warning that does not apply
 * to it. Getting added here is a claim about isolation, which is the right
 * thing to have to make deliberately.
 */
const CLONES_PER_RUN: readonly BackendKind[] = ["container", "firecracker", "e2b", "remote"];

/**
 * One line about what concurrent runs will share, or undefined when there is
 * nothing worth saying.
 *
 * Silent at `concurrency` 1, because nothing overlaps and a warning on the
 * default configuration is noise that teaches people to ignore warnings. Silent
 * on a backend that clones per run, because the sharing does not exist there.
 */
export function concurrencyAdvice(config: GhostrailConfig): string | undefined {
  const { concurrency } = config.guardrails;
  if (!Number.isFinite(concurrency) || concurrency <= 1) return undefined;
  if (CLONES_PER_RUN.includes(config.backend.kind)) return undefined;

  // Only when the factory is still borrowing the operator's checkout. With its
  // own clone (TJ-1586) this hazard is gone, and a warning describing something
  // the operator already turned off costs trust in every other warning.
  const shared = [
    ...(config.backend.managedCheckout ? [] : ["a git object store shared with your own work"]),
    "your tool caches (one pnpm/cargo store for every gate at once)",
    "this machine (N agents plus N gate runs)",
  ];
  // Joined, not newline-separated: the caller decides framing, and a warning
  // that smuggles line breaks into someone else's log format is rude.
  return [
    `concurrency ${concurrency} on local-worktree: runs will share ${shared.join(", ")}.`,
    "The container backend gives each run its own filesystem.",
  ].join(" ");
}

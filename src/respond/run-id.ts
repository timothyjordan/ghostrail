import type { Logger } from "../loop/ports.js";
import { type RunLookup, findRunIdForPr } from "./run-row.js";

/**
 * The run id of the row a PR already has, or undefined when there is none (or
 * no store to ask). Shared by both respond flows: answering comments and
 * resolving conflicts before a merge are each more work on the item that row
 * is about, not new items (specs/respond-continues-its-run-row.spec.md).
 *
 * Best-effort. A store that cannot be read logs and yields undefined, so the
 * pass records a new row instead of failing over a lookup.
 */
export async function findExistingRunId(
  deps: { runs?: RunLookup },
  pr: { number: number },
  logger: Logger,
): Promise<string | undefined> {
  if (deps.runs === undefined) return undefined;
  try {
    return findRunIdForPr(await deps.runs.listRuns(), pr.number);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`respond #${pr.number}: could not read the run store: ${message}`);
    return undefined;
  }
}

import type { EventSink, RunEvent, RunRow } from "./events.js";

/**
 * The seam between the loop and wherever its history is kept.
 *
 * `EventSink` already covered the write side, so the loop could always emit
 * into anything. The read side was the concrete `FileStore`, which is what tied
 * the board and the dashboard to one implementation and to one machine.
 *
 * Extracting it is the prerequisite for state that lives somewhere shared, so a
 * ghostrail can move between this machine and a Firecracker runner with its
 * history following the repo rather than the host. The remote implementation is
 * deliberately not here: what the remote should be, and how an append-only
 * event log behaves on storage that cannot append, are open questions in
 * TJ-1589, and guessing at them would bake an answer into this interface.
 */

export interface RunFilter {
  state?: string;
  /** Only runs whose startedAt is at or after this epoch-millis timestamp. */
  since?: number;
}

export interface RetentionPolicy {
  /** Drop run rows older than this many ms (by startedAt). */
  retainRunsMs?: number;
  /** Drop events older than this many ms (by ts). */
  retainEventsMs?: number;
  /** Drop artifacts older than this many ms (by mtime). */
  retainArtifactsMs?: number;
  /** Cap total artifact bytes; oldest are removed first when over. */
  maxArtifactBytes?: number;
  /** Grace period (ms) after merge before a factory branch is pruned. */
  retainMergedBranchesMs?: number;
}

/**
 * Reading and writing one repo's run history.
 *
 * Extends {@link EventSink} rather than restating `emit`, so anything that can
 * be a store can already be handed to the loop.
 */
export interface RunStore extends EventSink {
  /** Record an event and fold it into its run's row. */
  append(event: RunEvent): Promise<void>;
  /** One run's folded row, or undefined when there is no such run. */
  getRun(runId: string): Promise<RunRow | undefined>;
  /** Matching rows, newest first. */
  listRuns(filter?: RunFilter): Promise<RunRow[]>;
  /** One run's events, in the order they happened. */
  getEvents(runId: string): Promise<RunEvent[]>;
  /** Store content addressably; returns its hash. */
  putArtifact(content: string | Buffer): Promise<string>;
  /** Content by hash, or undefined when it is not held. */
  getArtifact(hash: string): Promise<Buffer | undefined>;
  /** Drop what the policy says is past keeping. */
  prune(policy: RetentionPolicy, now: number): Promise<void>;
}

/**
 * True for a string that is a real artifact hash: 64 lowercase hex characters,
 * exactly what `putArtifact` returns from a sha256 digest.
 *
 * This exists because artifact hashes arrive from URLs. A store keeps its
 * artifacts in one flat directory and looks them up by joining the hash onto
 * that path, so a "hash" of `../../secrets.env` reads a file the store does not
 * own. `new URL()` leaves `%2F` encoded in a pathname, so a percent-encoded
 * traversal survives a `split("/")` intact and only becomes slashes again at
 * `decodeURIComponent`, which is late enough to look like an ordinary segment.
 *
 * Anything `putArtifact` produced passes. Anything else was never in the store
 * to begin with, so rejecting it costs a caller nothing it could have had.
 */
export function isArtifactHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

# Spec: `ghostrail watch --self-update-restart`

Source of intent: TJ-1655. Written from the issue description, not from the
implementation.

## Problem

`ghostrail watch` runs ticks forever, and `ghostrail self-update` upgrades the
CLI once, in the foreground, as a manual step. Nothing connects the two: a
long-running `watch` process keeps running the version it started with until
someone notices it is stale, stops it by hand, updates, and starts it again
with whatever flags it originally used. That manual step is easy to forget on
a machine nobody is watching, and easy to get wrong (an operator restarting
`ghostrail watch --interval 5m` from memory can drop a flag the original
invocation had).

`watch` also must never update mid-tick: killing the process while an agent
run, a gate, or a publish is in flight abandons that work exactly as if the
process had crashed.

## Public surface

```ts
interface WatchFlags {
  intervalMs: number;
  intervalLabel: string;
  maxTicks?: number;
  /** Present (true) only when --self-update-restart was given. */
  selfUpdateRestart?: boolean;
}

export function parseWatchFlags(argv: readonly string[]): WatchFlags | undefined;

export interface SelfUpdateRestartDeps {
  currentVersion?: string;
  /** The version the registry publishes as `latest`, or undefined if unreachable. */
  latestVersion?: () => Promise<string | undefined>;
  selfUpdate?: (argv: readonly string[], streams: CommandStreams) => Promise<number>;
  /** Replaces the running process with a new one given the same watch argv. */
  restart?: (watchArgv: readonly string[]) => void;
}

/**
 * Checks whether a newer ghostrail is published; if so, updates and relaunches
 * with the same `watch` arguments. Resolves `true` when a restart was started.
 */
export function maybeSelfUpdateAndRestart(
  watchArgv: readonly string[],
  streams: CommandStreams,
  deps?: SelfUpdateRestartDeps,
): Promise<boolean>;
```

## Behavior

**Opt-in only.** `ghostrail watch` behaves exactly as before unless
`--self-update-restart` is given. `parseWatchFlags` returns `selfUpdateRestart`
only when the flag was present (true); it is absent, not `false`, the same
convention `maxTicks` already follows, so existing callers that assert the
exact shape of the parsed flags for a plain `watch` invocation are unaffected.

**Checked once per tick, never mid-tick.** With the flag set, `watch` checks
whether a newer version is published after each tick finishes and before the
next one would start. `watchLoop` already guarantees `tick()` is awaited to
completion before anything after it runs, so this check — and everything that
follows from it — only ever happens between ticks. An in-flight tick always
finishes; the check never interrupts one.

**No newer version.** When the registry has nothing newer than the running
version (including when the registry is unreachable, i.e. `latestVersion`
resolves `undefined`), nothing else happens: no install runs, no restart is
requested, and the loop continues ticking on its normal interval. This is the
"pause ticks / picking up new work" the issue describes: because the decision
is made between ticks, refusing to start a new one *is* the pause, with no
separate flag or file needed to express it.

**A newer version is available.** The running process:

1. Runs the update the same way `ghostrail self-update` does (same
   `cmdSelfUpdate` code path: resolve `latest`, `npm install -g` the exact
   version, verify the binary on PATH actually changed, refresh the skill).
2. On success, relaunches with the exact argv `watch` was given — the same
   flags, in the same order, including ones this feature does not itself
   interpret (e.g. `--interval 5m`, or any flag a future `watch` might grow).
   The new process is a separate, detached process so the relaunch survives
   the current one exiting; the current process's own `watch` loop then stops
   (no further ticks) and the process exits normally. This is "stop the
   process, then start back up with the previous command": the exit and the
   relaunch are two different processes, not a mid-life mutation of this one.
3. On failure (`cmdSelfUpdate` returns non-zero — npm failed, the version did
   not change, or the skill step failed), the failure is reported and **no
   restart happens**: the current process keeps running on its current
   version and ticking normally, so a bad update attempt degrades to "still
   running the old version" rather than stopping the factory.

**Frequency.** The check happens on the tick cadence (`--interval`), not on
its own separate timer. A `watch` polling every 5 minutes checks for an update
at most once every 5 minutes.

## Unaffected

- `ghostrail self-update` (no `--restart`) is unchanged: this feature calls the
  same `cmdSelfUpdate` function rather than duplicating its npm/verify/skill
  logic.
- `ghostrail run` (a single tick, no loop) does not gain this flag: there is no
  "next tick" for it to check between.
- `--self-update-restart` does not touch `control.json`: the existing
  board-driven pause/resume flag is orthogonal, and leaving it alone avoids a
  restarted process coming back up already paused because a prior run left it
  disabled.

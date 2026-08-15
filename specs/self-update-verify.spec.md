# Spec: self-update verification (`cmdSelfUpdate`)

Source of intent: TJ-1508. Written from the bug report and the intended
behavior, not from reading the fix.

## Problem

`ghostrail self-update` printed its success path and then `ghostrail version`
still reported the old version. It trusted npm's exit code, and npm exiting 0
only means it installed something somewhere. When several node versions are
installed (mise, nvm, asdf), the global prefix npm writes to is often not the
one PATH resolves, so the update lands under a different node and nothing on
PATH changes. npm's own output was discarded, so there was no clue.

The skill step then ran unconditionally by spawning `ghostrail skill`, which on
a failed update is the OLD binary. It reinstalled the OLD skill and reported
"already up to date", so a failed update left a stale skill and claimed
everything was current.

## Public surface

```ts
export interface SelfUpdateDeps {
  currentVersion?: string;
  npmInstall?: (version: string) => Promise<ExecResult>;
  installedVersion?: () => Promise<string | undefined>;
  runSkill?: (argv: readonly string[]) => Promise<ExecResult>;
  locations?: () => Promise<{ npmRoot?: string; which?: string }>;
}

export function cmdSelfUpdate(
  argv: readonly string[],
  streams: CommandStreams,
  deps?: SelfUpdateDeps,
): Promise<number>;
```

## Behavior

It always reports the version it is starting from before doing anything.

**npm fails** (non-zero exit). Exit 1. What npm printed is surfaced, preferring
its stderr and falling back to its stdout, because a silent failure is the whole
bug being fixed. The skill step does not run.

**npm succeeds but the version did not change.** This is a failure, not a
success: exit 1, saying it is still on the current version and that the new one
went elsewhere. It then reports the two facts that identify a split install, the
npm global root and the path PATH resolves, each omitted if unavailable, plus a
line explaining that a disagreement between them is the cause. The skill step
does not run. **This is the load-bearing case**: the bug was reporting success
here.

**npm succeeds but `ghostrail` is not on PATH** (`installedVersion` resolves
undefined). Exit 1, saying it cannot verify. The skill step does not run.

**npm succeeds and the version changed.** Reports the transition naming both the
old and the new version, then runs the skill step with the arguments it was
given, and forwards the skill step's stdout.

- If the skill step fails, exit 1 with its stderr, or a fallback message when
  that is empty.
- Otherwise exit 0.

**The skill step runs only on a real update.** In every failure case above it
must not run at all, since spawning it would invoke the old binary and rewrite
the old skill while reporting it as current. A test must assert it was not
called, not merely that the exit code was 1.

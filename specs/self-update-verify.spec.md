# Spec: self-update verification (`cmdSelfUpdate`)

Source of intent: TJ-1508, extended by TJ-1512. Written from the bug reports and
the intended behavior, not from reading the fix.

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

**Second problem (TJ-1512).** The first fix treated "the version did not change"
as proof of a split install. It has two causes and they were collapsed:

1. there was nothing newer to install, which is success
2. the install landed where PATH does not resolve, which is failure

Nothing asked the registry what `latest` was, so a user already on the newest
version was told the update "went somewhere else" and handed a diagnostic
inviting them to find a disagreement between two paths that were identical. It
also exited 1, so a wrapping script saw a failure when everything was fine.

## Public surface

```ts
export interface SelfUpdateDeps {
  currentVersion?: string;
  /** The version the registry publishes as `latest`, or undefined if unreachable. */
  latestVersion?: () => Promise<string | undefined>;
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

**It resolves `latest` before installing.** Checking first is what removes the
ambiguity. If the current version already equals `latest`, no install runs at
all, so the "version did not change" branch below can only be reached when a
newer version is known to exist. That is what makes "it went somewhere else" a
correct diagnosis rather than a guess.

**Already on the latest** (`latestVersion` resolves a value equal to the current
version). This is success, not failure. It says so, naming the version, and does
**not** call `npmInstall` at all. A test must assert the install was not called,
not merely that the exit code was 0. It then runs the skill step and follows the
same rules as the updated case below: forward its stdout, exit 1 with its stderr
if it fails, otherwise exit 0.

Running the skill step here is deliberate and does not contradict the rule
further down. That rule exists because spawning `ghostrail skill` after a *failed*
update invokes the old binary. Here the binary on PATH is the newest one, and an
installed skill can be older than the CLI independently, so refreshing it is
correct.

**npm fails** (non-zero exit). Exit 1. What npm printed is surfaced, preferring
its stderr and falling back to its stdout, because a silent failure is the whole
bug being fixed. The skill step does not run.

**npm succeeds but the version did not change, and a newer version is known to
exist.** This is a failure: exit 1, saying it is still on the current version and
that the new one went elsewhere. It then reports the two facts that identify a
split install, the npm global root and the path PATH resolves, each omitted if
unavailable, plus a line explaining that a disagreement between them is the
cause. The skill step does not run. **This is the load-bearing case**: the
original bug was reporting success here.

Reaching this branch requires `latestVersion` to have resolved a value different
from the current version. Having already ruled out "nothing newer existed", the
claim that the update went elsewhere is now sound.

**npm succeeds, the version did not change, and `latest` is unknown**
(`latestVersion` resolves undefined, e.g. the registry is unreachable). Exit 1,
because success cannot be verified. The wording must not assert that a newer
version exists, since that is exactly what could not be determined: it says the
latest version could not be determined and that ghostrail is still on the
current one, then offers the same location report as a possible cause. The skill
step does not run.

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

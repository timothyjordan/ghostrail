# Spec: an update that changed nothing explains itself from the evidence

Source of intent: TJ-1633. Written before the code.

## Problem

`self-update` resolved 0.15.1, installed 0.15.0, saw the version had not
changed, and said:

```
still on 0.15.0 after updating; the new version went somewhere else
npm installs into: /home/timothy/.nvm/versions/node/v24.16.0/lib/node_modules
your shell runs:   /home/timothy/.nvm/versions/node/v24.16.0/bin/ghostrail
If those disagree, you have more than one node version...
```

Those paths agree. The command printed the evidence disproving its own theory
and asserted the theory anyway, sending the operator to look for a second node
install that did not exist.

Nothing was misinstalled. `npm view` read the registry and got the new version
while `npm install` resolved the moving `latest` tag from a cached packument and
got the old one, which is what happens for a few minutes after a release.

The code's own comment shows where the reasoning failed: with the already-current
case ruled out, it held that an unchanged version *can only* mean a split
install. Ruling out one alternative does not leave one possibility.

## Public surface

```ts
export interface InstallLocations {
  npmRoot?: string;
  which?: string;
}

export type StalledUpdate =
  | { kind: "split-install" }
  | { kind: "stale-registry" }
  | { kind: "unknown" };

export function diagnoseStalledUpdate(locations: InstallLocations): StalledUpdate;

export function describeStalledUpdate(options: {
  current: string;
  wanted?: string;
  locations: InstallLocations;
}): string[];
```

## `diagnoseStalledUpdate`

Which explanation the machine's own layout supports.

- **`unknown` when either location is missing.** Nothing can be concluded from
  half the evidence.
- **`split-install` when the two are under different install prefixes.** npm
  wrote somewhere PATH does not resolve.
- **`stale-registry` when they are under the same prefix.** The split-install
  answer is disproved, and what remains is npm having installed a version older
  than the one that was resolved.

**The prefix is the grandparent of each path.** npm's global root and its bin
directory are siblings, not nested: `<prefix>/lib/node_modules` against
`<prefix>/bin/ghostrail`. A check for "the binary lives under the root" would
call every healthy install a split one, which is the shape of the original bug.

Never throws, for any strings, including ones that are not paths.

## `describeStalledUpdate`

The lines to print, without trailing newlines, so the caller decides framing.

- **When `wanted` is absent**, nothing is known about what should have landed,
  so nothing is concluded: it says the latest version could not be determined,
  gives the locations, and hedges with "if those disagree". Withholding them
  would drop the likeliest cause on the one path where there is no better guess.
- **For `stale-registry`**, it names the version that is installed and the one
  that should be, says npm resolved the tag from its cache, and gives the exact
  install command that gets through it. It does **not** print the locations:
  two agreeing paths under a claim they contradict is precisely what made the
  original message misleading.
- **For `split-install`**, it gives the locations and states plainly that they
  disagree. That message was right for the case it was written for.
- **For `unknown` with a known `wanted`**, it gives whichever locations exist
  and keeps the conditional "if those disagree" wording.

Never claims the update succeeded, and never uses the vocabulary of success at
all. Saying npm "reported success" is accurate and still wrong here: these lines
are read while skimming, under a heading, and a reader who catches that word
moves on. The fact worth stating is the one that is unambiguous, that npm exited
0, which is also more precise about what was actually observed.

## Acceptance criteria

- Two paths under one prefix diagnose as `stale-registry`, not `split-install`.
- Two paths under different prefixes diagnose as `split-install`.
- A missing `npmRoot` or a missing `which` diagnoses as `unknown`.
- A `stale-registry` description names both versions and an exact-version
  install command.
- A `stale-registry` description contains neither location.

## Must

- Treat `<p>/lib/node_modules` and `<p>/bin/ghostrail` as one prefix, for any
  `<p>`.
- Return at least one line from `describeStalledUpdate`, always.
- Mention `current` in every description.
- Mention `wanted` in every description that has one.
- Include both locations in a `split-install` description when both are known.
- Be pure: no I/O, and the same input always yields the same output.

## Must not

- Must not diagnose `split-install` when the two prefixes match.
- Must not mention more than one node version in a `stale-registry` description.
- Must not print a location in a `stale-registry` description.
- Must not emit a line containing a newline.
- Must not throw for any input, including empty strings and non-path strings.

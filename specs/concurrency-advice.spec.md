# Spec: say what concurrency costs on the backend you actually have

Source of intent: TJ-1588, under TJ-1579. Written before the code.

## Problem

The working assumption when this was filed was that `concurrency > 1` needs the
container backend, because parallel git would break. Tested first: six
concurrent `git worktree add -B` calls against one repo all exited 0 and
produced six worktrees. Git is not the constraint, so a hard error would be
wrong, and so would silence.

What concurrent `local-worktree` runs genuinely share:

- **Tool caches.** N concurrent `pnpm install`, `cargo build`, or whatever the
  repo's gate commands are, against one shared cache. Usually safe by design,
  occasionally not, and entirely dependent on commands this code never sees.
- **The machine.** N agents plus N gate runs, where a gate is typically the
  repo's whole CI.
- **The object store**, but only when `[backend].managed_checkout` is off.
  TJ-1586 gave `local-worktree` its own bare clone precisely so a human's
  `git gc` cannot reach into a run; with that on, this one is gone.

The container backend has none of these: each run clones fresh into its own
filesystem.

## Public surface

```ts
export function concurrencyAdvice(config: GhostrailConfig): string | undefined;
```

## `concurrencyAdvice`

One line of warning, or undefined when there is nothing worth saying.

- **Undefined when `concurrency` is 1 or less.** Nothing is shared when nothing
  overlaps, and a warning on the default configuration is noise that teaches
  people to ignore warnings.
- **Undefined for any backend that clones per run.** `container` and its
  relatives isolate each run's filesystem, so the sharing this warns about does
  not exist. Naming the backends that *do* clone, rather than special-casing
  `local-worktree`, keeps a future backend from silently inheriting a warning
  that does not apply to it.
- **A warning for `local-worktree` above 1**, naming what is actually shared.
- **The object store is named only when `managed_checkout` is off.** With it on,
  the factory has its own clone and the warning would be false. A warning that
  describes a hazard the operator already turned off is worse than none, because
  it costs trust in every other warning.
- **The message names the alternative**, so someone reading it knows what to do
  rather than only what to fear.

Never throws, and never depends on anything but the config it is handed: the
same config always produces the same line.

## Where it is said

Once per process, not once per tick. `run` does one tick, so the two are the
same; `watch` does many, and repeating this every five minutes would bury it.
`start` says it too, because that is where someone configures a ghostrail and
the moment they can still change their mind.

## Not a gate

No hard error. A trusted solo repo with a cheap gate runs concurrent worktrees
perfectly well, and refusing would be the tool overruling someone who knows
their own setup. The point is that the tradeoff is stated, not that it is
forbidden.

## Acceptance criteria

- `concurrency` of 1 produces no advice on any backend.
- `concurrency` above 1 on `container` produces no advice.
- `concurrency` above 1 on `local-worktree` produces advice.
- The advice mentions the object store only when `managed_checkout` is false.

## Must

- Return undefined for `concurrency` values of 1, 0, or negative.
- Mention tool caches and machine load whenever advice is returned.
- Mention the container backend as the alternative whenever advice is returned.
- Return a single line, with no trailing newline, so the caller decides framing.
- Be pure: no I/O, and the same config always yields the same string.

## Must not

- Must not return advice for a backend that clones each run.
- Must not mention a shared object store when `managed_checkout` is true.
- Must not throw for any config, including one with an unexpected backend kind.
- Must not contain a newline.

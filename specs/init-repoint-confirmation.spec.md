# Spec: `init` never repoints a registry entry without being asked (TJ-1652)

Source of intent: found while adopting regions in ghostrail's own prompts
(TJ-1651). Written from the report and the intended behavior, before the fix.

## Problem

`registerGhostrail` (`src/cli/commands.ts`) is called by both plain `ghostrail
init <template>` and `ghostrail init <template> --update`. When the repo it is
scaffolding already has a registry entry under its repo identity, but that
entry's `path` points somewhere else, it rewrote the entry to the new checkout
on the spot:

```
this repo already has the ghostrail "ghostrail"; pointed it at this checkout
  was: /home/timothy/Development/ghostrail
  now: /home/timothy/Development/Projects/ghostrail/ghostrail-2
```

A second clone of a registered repo is ordinary: one checkout for the factory,
one for hand editing. Running `init --update` in the second clone to pick up a
template change repointed the entry that governs which checkout `ghostrail
start` runs unattended against, including its `watch = true`, with no prompt
and no way to decline.

This is not what `--update` promises everywhere else in this file: it writes
only what it can prove is safe, and refuses to touch anything it cannot prove
about rather than guess. Repointing a registry entry unattended `start` reads is
a much larger act than anything else `--update` does, and it was the one thing
it did without asking.

Adopting a **legacy** entry (one with no `repo` identity yet, from a registry
written before TJ-1584) is a different case and is not what this issue is
about: that entry has no identity to be repointed away from, and turning it
into an identity-keyed entry pointed at the checkout that resolved it is the
one-time migration TJ-1584 added on purpose. This spec does not change that
path.

## Behavior

`registerGhostrail` gains an explicit `repoint` option (default off). It
applies only to the case that was silent: an existing entry that already has a
`repo` identity, matching this checkout's identity, whose `path` is a
*different* checkout.

- **`repoint` off (the default) and the paths differ:** the registry is left
  untouched. Nothing is written. The command reports the mismatch instead of
  acting on it:

  ```
  this repo already has the ghostrail "<name>", registered at a different checkout
    registered: <existing.path>
    this one:   <this checkout's path>
    `ghostrail ls` lists it; re-run with --repoint to point it here instead
  ```

  This mirrors how a stale entry is already reported by `ghostrail ls` rather
  than pruned: the registry does not move itself, a human does.

- **`repoint` on:** the entry's `path` is rewritten to this checkout, exactly
  as before this fix. Every other field the entry already carries survives
  unchanged, `watch` above all: passing `--repoint` moves where the ghostrail
  runs from, and must never be the thing that also switches `watch` back on for
  a ghostrail the operator turned off. The command reports what it did:

  ```
  this repo already has the ghostrail "<name>"; pointed it at this checkout
    was: <old path>
    now: <this checkout's path>
  ```

- **Paths already match:** unaffected either way; nothing is written and
  nothing is printed, exactly as before this fix.

- **Legacy adoption** (`existing.repo === undefined`, found via
  `findForRepoResolving`'s origin-resolving fallback): unaffected by `repoint`.
  It adopts automatically and reports `adopted the existing ghostrail "<name>"
  for <repoId>`, exactly as before this fix.

## CLI surface

`ghostrail init <template> [--repo <path>] [--force|--diff|--update]
[--repoint]`.

- `--repoint` is a new flag on `cmdInit`, independent of `--update`: the same
  silent-repoint risk exists on a plain `init` run against a second checkout of
  a registered repo, since both call paths share `registerGhostrail`. Passing
  it opts into the repoint on either form.
- `--repoint` alone, without a mismatch to resolve, does nothing observable: no
  entry exists to repoint, or it already points here.
- `--repoint` has no effect together with `--diff`, since `--diff` never calls
  `registerGhostrail`.

## Unaffected

- A first-time registration (no existing entry for this repo's identity or
  path) is unchanged: it still appends a new entry with `watch = true`.
- Everything `--update` does to template files and managed regions is
  unchanged. This only touches the registry-write step at the end of both
  `init` and `init --update`.
- `ghostrail ls`'s own reporting of stale/missing entries is unchanged.

# Spec: `init` declines to register a ghostrail scaffolded in a temp directory

Source of intent: TJ-1654. Written before the implementation.

## Problem

`registerGhostrail` (`src/cli/commands.ts`) resolves whatever path `init` is
handed and registers it, with no opinion about where that path is. A scaffold
run in a scratch directory becomes a permanent, watched ghostrail: `watch`
defaults to `true`, so `ghostrail start` would bring up a systemd unit pointed
at a directory that is going to vanish. For a repo with no usable remote, the
path *is* the identity (`repo = "local:/tmp/.../demo"`), so it is not just a
hint that dies with the directory, it is the key the run store and the service
unit are derived from.

Observed on the development machine: five entries under
`/tmp/claude-1000/.../scratchpad/` from a single day of trying `init` out,
taking the registry from two real ghostrails to seven.

Scaffolding into a scratch directory is a reasonable thing to do, and it is
exactly how people try the tool out. The scaffolding is not the problem;
registering it globally, and switching it on by default, is.

## Public surface

```ts
// src/global/tempdir.ts
export interface TempEnv {
  TMPDIR?: string;
}

export function tempRoots(env: TempEnv): string[];
export function isUnderRoot(path: string, roots: readonly string[]): boolean;
export function isTempPath(path: string, env: TempEnv): Promise<boolean>;
```

and, on `ghostrail init`:

```
ghostrail init <template> [--repo <path>] [--force|--diff|--update] [--register]
```

## `tempRoots`

The temp directory roots a path is checked against: `/tmp` and `/var/tmp`
always, plus `env.TMPDIR` when it is set to a non-empty string. Order is not
significant; callers only ever test membership. Pure, never throws.

## `isUnderRoot`

Whether `path` is exactly one of `roots`, or nested under one, comparing by
path component rather than by string prefix: `/tmp/foobar` is **not** a child
of `/tmp/foo`, even though `"/tmp/foobar".startsWith("/tmp/foo")` is true.
Both `path` and every root are assumed already resolved (symlinks followed);
this function does no I/O and is pure.

## `isTempPath`

Whether `path` is at or under a temp directory: `$TMPDIR`, `/tmp`, or
`/var/tmp` (via {@link tempRoots}). Before comparing, `path` and every root are
resolved through symlinks (`fs.realpath`), so `/tmp/x` and a `$TMPDIR` that
happens to point at the same place, by a different spelling, are one answer
rather than two.

**Best-effort resolution.** A path or root that does not exist, or cannot be
read, is compared using its given (unresolved) form rather than failing the
check. `isTempPath` never throws.

## Registering

`registerGhostrail` computes the absolute path it is about to register, same
as today, then decides whether to register at all:

- **A path at or under a temp directory is not registered by default.** The
  command still does everything else it always did (scaffolding, or template
  update) and exits 0; only the registry write is skipped. The message says
  plainly what happened and why, and how to register anyway (below). This is
  not a silent skip: staying quiet here is exactly the bug (`registerGhostrail`
  wrote to the registry every time, without saying it was optional and without
  giving the operator an obvious way to have declined).
- **`--register` on the `init` command overrides this refusal.** Someone who
  really does want to watch a directory under `/tmp` (or wants to test
  registration itself) can say so explicitly, and the ghostrail registers
  exactly as it would for any other path. `--register` has no effect when the
  target is not a temp directory: registration proceeds either way.
- The check runs **before** the existing-entry lookup, so it also protects the
  case where the repo identity already has an entry elsewhere (a real remote
  cloned into a scratch directory): re-pointing that entry's `path` at a
  directory that is about to vanish is the same failure by a different route,
  and `--register` overrides this case too.
- Every other rule already documented in `specs/ghostrails-registry.spec.md`
  for "Registering" is unchanged: `watch` is never flipped on an existing
  entry, and a registry that fails to parse or write still only warns.

`applyTemplateUpdate` (`init --update`) calls the same `registerGhostrail` and
is covered by the same rule and the same `--register` override.

## Unaffected

- `--diff` never registers anything, temp directory or not; nothing here
  changes that.
- A path that is *not* under a temp directory registers exactly as it did
  before this change: same adoption/re-pointing logic, same `watch` defaulting
  to `true` for a brand new entry.
- `ghostrail ls`, `ghostrail start`, and every other reader of the registry are
  unchanged: this only affects whether `init` writes a new or updated entry in
  the first place.
- There is still no `ghostrail forget`; removing a bad entry by hand-editing
  `ghostrails.toml` remains the only undo, unchanged by this issue.

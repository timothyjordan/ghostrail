# Spec: the ghostrails registry (`src/global/registry.ts`)

Source of intent: TJ-1544. Written before the implementation.

## Problem

There is no registry. `ghostrail.toml`, `prompts/`, `ghostrail.template.json`,
and `.factory/` all live in the repo, and `~/.config/ghostrail/` holds exactly
two things: `secrets.env` and the composed `claude/` profile. `init` writes
nothing outside the repo it targets.

So the only answer to "which repos is ghostrail set up for" is "whichever
directories you happen to run it in". Watching several means remembering them
yourself, and `ghostrail start` (TJ-1545) has nothing to offer a checkbox list
of.

## Vocabulary

A repo ghostrail watches is **a ghostrail**. Plural **ghostrails**. New surfaces
use that noun: "Which ghostrails do you want to start?". Renaming existing
output is not in scope.

## The file

`ghostrails.toml` in the global dir, beside `settings.toml`:

```toml
[[ghostrail]]
name  = "example-app"
path  = "/home/alice/Development/example-app"
added = "2026-08-21"
watch = true
```

- **`path` is the identity.** Absolute. Names collide, paths do not. Registering
  a path already present updates that entry in place rather than appending a
  second.
- **`name`** is display only, from `[factory].name` or the directory name.
- **`added`** is an ISO date, for the operator's benefit. Nothing reads it.
- **`watch`** is *desired* state, not live state: whether `start` should bring
  this ghostrail up. It is the one flag the board writes and the supervisor
  reads, so all three agree without a second source of truth.

## Public surface

```ts
export interface Ghostrail {
  name: string;
  path: string;
  added: string;
  watch: boolean;
}

export function parseRegistry(toml: string): Ghostrail[] | undefined;
export function renderRegistry(entries: readonly Ghostrail[]): string;
export function upsert(entries: readonly Ghostrail[], entry: Ghostrail): Ghostrail[];
export function findByPath(entries: readonly Ghostrail[], path: string): Ghostrail | undefined;
```

## `parseRegistry`

Parses the file into entries, or returns `undefined` when it cannot be trusted.

**All or nothing.** Unparseable TOML, a root that is not a table, a `ghostrail`
key that is not an array of tables, or *any* entry missing a string `name`,
a string `path`, a string `added`, or a boolean `watch`, all yield `undefined`.

This mirrors how `readManifest` treats a malformed manifest, and for the same
reason: a half-trusted registry is worse than none. Silently dropping one bad
entry would quietly stop watching a ghostrail, and the operator would have no
signal that anything was wrong.

**An absent `[[ghostrail]]` array is an empty registry, not a malformed one.** A
file holding only comments, or nothing at all, parses to `[]`. That is a real
state (nothing registered yet), distinct from "this file is broken".

**An explicitly empty array is the same empty registry.** `ghostrail = []` is an
array of tables that happens to hold none, so it parses to `[]` exactly as an
absent array does. Reading it as "not an array of tables" and rejecting the file
would mean the natural way to write down "no ghostrails" is an error, which is
absurd.

**Unknown keys on an entry are ignored, and the entry still parses.** The four
known fields are read; anything else is dropped without complaint and does not
survive into the result. This is deliberate forward compatibility: a later
ghostrail that adds a field must not make every older CLI reject the whole
registry. Rejection is reserved for a field that is present and *wrong*, which
is a mistake, rather than a field that is merely unfamiliar, which is a version
skew.

**Two entries at the same `path` make the file malformed.** `path` is the
identity, so a file claiming two different entries for one identity is a
contradiction, not a preference to resolve. The file is hand-editable and this
is a plausible way to break it (copy a block, edit the name, forget the path),
so it has to be caught rather than silently half-honoured: picking the first
would ignore an edit the operator clearly meant, and picking the last would
ignore the other one.

Rejecting here is what keeps the rest of the module simple. **A parsed registry
never contains duplicate paths**, so `upsert` and `findByPath` never have to
answer what a duplicate means. Should a caller hand-construct one anyway, both
act on the first match; that is a consequence of the invariant, not a promise
worth relying on.

**Order is preserved exactly** as written. Nothing sorts.

**The array is fresh on every call**, and so are the entry objects in it.
Nothing is cached or shared between parses, so a caller may keep or mutate what
it gets back without affecting a later one.

Never throws, for any input.

## `renderRegistry`

The TOML for a set of entries: a header comment saying what the file is and that
it is safe to hand-edit, then one `[[ghostrail]]` block per entry **in the order
given**, then a trailing newline.

**The layout is part of the contract, not an illustration.** Keys are padded so
the `=` signs line up within a block, and consecutive blocks are separated by a
single blank line. Both exist for the person the header invites to open this
file: run together, the blocks are hard to scan and give noisier diffs when one
entry changes.

Round-trips: `parseRegistry(renderRegistry(entries))` equals `entries` **for any
entries with unique paths**. That property is what keeps a rewrite from mangling
a file the operator has edited.

The precondition is doing real work, and it is the one place the two functions
are deliberately asymmetric. `renderRegistry` is dumb: hand it two entries
sharing a path and it writes two blocks, which `parseRegistry` then rejects as
malformed. Render does not deduplicate, reorder, or validate, because the
invariant belongs at one boundary and that boundary is the parse.

Nothing reachable produces such an array. `upsert` replaces by path rather than
appending a duplicate, and a parsed registry never contains one, so the only way
to build it is by hand. It is written down here so the asymmetry is a known
property rather than a surprise, not because a caller is expected to hit it.

Never throws. Deterministic.

## `upsert`

Returns a new array with `entry` added or replacing the existing entry at the
same `path`.

- **Replacing keeps position.** An updated entry stays where it was, so a diff
  of the file shows a changed block rather than a move.
- **Adding appends.** New entries go last.
- **Path comparison is exact string equality.** Callers resolve to an absolute
  path before calling; normalizing here would mean guessing at symlinks and
  platform separators in a pure function that cannot touch the disk.

Neither argument is mutated. Never throws.

**No defensive copy.** The returned array holds the very `entry` object it was
given, not a clone. Copying would be a promise callers could come to rely on,
and this module does not want to make it: hand an entry over and treat it as
spent. The guarantee that matters, and the one worth relying on, is that neither
*argument* is mutated by the call.

## `findByPath`

The entry at `path`, or `undefined`. Exact string equality, same reasoning.

## Registering

`init` registers the repo it scaffolds. `init --update` registers the repo when
it is not already present, which is how a ghostrail that predates the registry
gets adopted without re-scaffolding.

**Neither ever changes `watch` on an entry that already exists.** Re-running
`init --update` on a ghostrail the operator has deliberately switched off must
not switch it back on. A new entry defaults to `watch = true`, because someone
scaffolding a factory means to run it.

**Registration never fails a command.** If the global dir is unwritable, `init`
warns and carries on: scaffolding a repo is the job, and registering it is a
convenience. The reverse (a scaffold aborted over a registry write) would be a
worse trade.

## `ghostrail ls`

Prints each entry: name, path, watch flag, and its **health**, which is one of

- `ok`: the path exists and holds a `ghostrail.toml`
- `no config`: the path exists but has no `ghostrail.toml`
- `missing`: the path does not exist

A stale entry is reported, never auto-pruned. Someone with an unmounted drive or
a repo on a detached worktree has not stopped wanting that ghostrail, and
deleting their config to tidy a listing would be presumptuous. The output names
the command to remove one deliberately.

An empty registry prints what that means and how to add one, not a blank table.
A malformed registry says the file could not be parsed and names its path, so
the fix is obvious.

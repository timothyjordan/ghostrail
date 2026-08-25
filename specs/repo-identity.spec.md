# Spec: a ghostrail is keyed on its repo, not its directory

Source of intent: TJ-1584, under TJ-1579. Written before the code.

## Problem

`src/global/registry.ts:16` says it outright:

```ts
/** Absolute path to the repo. This is the identity. */
path: string;
```

So two checkouts of one repo are two ghostrails. Running
`ghostrail init code-local --update` in a second clone produced a second entry,
a second unit, and a second watcher polling the same tracker query against the
same GitHub repo.

The repo-level identity is already computed and thrown away: `resolveRepoSlug`
derives `owner/repo` from `[factory].source` or `git remote get-url origin`, for
`gh --repo`. It drops the host, so it cannot serve as an identity on its own.

## Public surface

```ts
export function canonicalRepoId(remote: string): string | undefined;
export function localRepoId(path: string): string;
export function repoKey(id: string): string;
```

## `canonicalRepoId`

The canonical identity of the repo a git remote points at, as
`host[:port]/path/to/repo`, or undefined when the remote is not one.

Two spellings of one repo must produce one string:

```
git@github.com:timothyjordan/ghostrail.git      ┐
https://github.com/timothyjordan/ghostrail      ├─> github.com/timothyjordan/ghostrail
https://github.com/timothyjordan/ghostrail.git  │
ssh://git@github.com:22/timothyjordan/ghostrail ┘
```

- **Both forms are read**: scp-like (`git@host:path`) and URL
  (`scheme://[user@]host[:port]/path`). Userinfo is dropped; it is a credential,
  not part of the repo's identity.
- **A default port is dropped**, so `:22` for ssh, `:443` for https, `:80` for
  http, and `:9418` for git compare equal to no port. A non-default port is
  kept, because a different port really can be a different server.
- **A trailing `.git` and any trailing slashes are stripped.**
- **The whole result is lowercased.** Hosts are case-insensitive, and so are
  repos on the forges people use, so `github.com/Owner/Repo` and
  `github.com/owner/repo` are one repo and must not become two. This is the one
  deliberately lenient rule here: on a case-sensitive host it could merge two
  repos differing only in case, which is judged far less likely than someone
  typing a clone URL with different capitalisation.
- **More than two path segments are kept**, so a GitLab subgroup
  (`gitlab.com/group/sub/repo`) is a distinct repo rather than an unparseable
  one.
- **At least one path segment is required.** A bare host identifies no repo.
- **Undefined for anything that is not a remote**, including a local filesystem
  path, a `file://` URL, and empty or whitespace-only input. A local path has no
  remote identity, and inventing one from a directory is the bug being fixed.
- **Never throws**, for any string.

Otherwise strict. Anything unrecognised is undefined rather than guessed,
because the two failure directions are not symmetric: wrongly merging two repos
pools their history and cannot be undone, while wrongly separating two clones
leaves today's behavior in place.

## `localRepoId`

The identity of a repo with no usable remote, from its absolute path.

Prefixed `local:/` so it can never collide with a `host/...` identity, and so an
entry that is path-keyed is visibly path-keyed rather than silently so. The path
is kept verbatim after the prefix, apart from guaranteeing the leading slash:
it is already absolute in practice, and case-folding a path would be wrong on a
case-sensitive filesystem.

The full `local:/` is the marker, and `isLocalRepoId` is what tests it. The
shorter `local:` looks like the marker and is not one, because a host named
`local` on a non-default port yields `local:22/owner/repo`. Making the longer
prefix structural, rather than relying on every caller to pass an absolute path,
is what keeps that distinction from becoming a latent misclassification.

## `repoKey`

A filesystem-safe directory name for an identity, for the state directory a
later phase introduces.

- Every character outside `a-z`, `0-9`, `.`, `_`, `-` becomes `-`, and runs of
  `-` collapse to one, with leading and trailing `-` trimmed.
- The readable part is truncated to a bounded length, so a deep subgroup path or
  a long local path cannot produce a name the filesystem rejects.
- A short hash of the **full** identity is always appended. Truncation and
  character folding both lose information, so two different identities can
  reduce to the same readable stem; the hash is what keeps the key unique.
- The result is never empty, even for an identity that folds away to nothing.
- Deterministic: the same identity always yields the same key.


## Acceptance criteria

- Every spelling of one repo canonicalizes to one string: scp and URL forms,
  with or without `.git`, with or without a default port, in any letter case.
- `canonicalRepoId` returns undefined for a local path, a `file://` URL, a bare
  host with no path, and empty or whitespace-only input.
- `localRepoId(path)` returns `local:` followed by the path unchanged.
- `repoKey` is deterministic, filesystem-safe, and never empty.

## Must

- Read both the scp form (`git@host:path`) and the URL form
  (`scheme://[user@]host[:port]/path`).
- Drop userinfo, so a credential in the URL never changes the identity.
- Drop only the scheme's default port (22 ssh, 443 https, 80 http, 9418 git) and
  keep any other port.
- Strip one trailing `.git` and any trailing slashes.
- Lowercase the whole result.
- Keep every path segment, so a three-segment subgroup path stays distinct from
  a two-segment one.
- Never throw, for any input string.
- Give `repoKey` output only characters from `a-z`, `0-9`, `.`, `_`, `-`.
- Append a hash of the full identity to every `repoKey`, so two identities that
  fold to the same readable stem still get different keys.

## Must not

- Must not return a value for input with no path segment after the host.
- Must not treat two different repos as one: differing host, differing owner,
  differing name, or differing non-default port must all stay distinct.
- Must not return anything from `canonicalRepoId` that equals a `localRepoId`
  result. Note this is *not* the same as "never starts with `local:`": a host
  genuinely named `local` on a non-default port canonicalizes to
  `local:22/owner/repo`, which is a legitimate identity. What must hold is that
  the two namespaces never overlap, which they cannot, because a local identity
  always has `/` after the colon and a canonical one always has a port there.
- Must not produce a `repoKey` containing `/`, `\`, a space, or a leading or
  trailing `-`.
- Must not let `repoKey` exceed a bounded length.

## Behavior

- `canonicalRepoId` is pure: the same input always gives the same output, and
  the input string is not modified.
- An identity of the form `host/owner/name` never collides with a `local:` one.

## The registry

`Ghostrail` gains the identity, and `path` stops being the key.

- Entries are keyed on the repo identity. `upsert` replaces by identity, so
  `init` in a second checkout of a known repo updates that ghostrail instead of
  adding one. (`upsert` itself is unconditional; TJ-1652, in
  `specs/init-repoint-confirmation.spec.md`, later gates *when the CLI calls
  it* for an entry that already has an identity, so this no longer happens as
  a side effect of an ordinary `init` in a second checkout.)
- `path` remains, as the checkout most recently used for that repo. It is a
  hint for a human and for a local-worktree run, not an identity.
- **A registry written before this still loads.** An entry with no identity is
  path-keyed exactly as it is today; nothing is rewritten until something else
  causes a write. The registry is advertised as hand-editable, so refusing to
  read yesterday's file would be the worst possible reading of that promise.
- **And it still upgrades.** Loading a legacy entry is only half of backward
  compatibility; the other half is that registering the same repo again finds
  it. Looking an entry up by repo identity can never match one that has no
  identity, so registration falls back to matching by path, and a hit is
  upgraded in place by adding `repo` rather than appended alongside.

  Order is part of the contract: **identity first, path second.** Two checkouts
  of one repo must resolve to the identity match, not to whichever path is
  looked at first.

  An upgrade keeps the entry's `name`, `added`, and `watch`. `watch` especially:
  re-registering must never switch a ghostrail back on that the operator
  deliberately turned off.

  Getting this wrong is not a cosmetic duplicate. Two entries for one repo each
  get a service unit, and two units for one repo is the bug this whole change
  exists to remove, arriving by way of the upgrade instead of a second clone.
- Two entries claiming one identity stay a parse failure, for the same reason
  two claiming one path already are: it is a contradiction, not a preference.

## Unit naming

`unitName` hashes the repo identity rather than the path, so one repo yields one
unit from any checkout. The display name still comes from `[factory].name`, and
is still display-only.

## Not in scope

Nothing moves on disk. The run store, lock, control file, and watermarks stay
inside each checkout until TJ-1585. This phase makes two checkouts one ghostrail
in the registry; it does not yet make them one in fact.

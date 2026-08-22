# Spec: provisioning gets past a branch an earlier run left behind

Source of intent: TJ-1564, and the TJ-1516 loop that exposed it. Written before
the code.

## Problem

One failed run wedged an item permanently on the local-worktree backend.

A factory branch name is derived from the item id, so every attempt at an item
uses the same name. Provisioning created that branch, the agent then failed, and
teardown removed the worktree without removing the branch. Every later tick
claimed the item, failed at provisioning, and reset it:

```
TJ-1516: errored, resetting: local-worktree provision failed:
fatal: a branch named 'ghostrail/tj-1516-make-the-cli-self-update-more-clear' already exists
```

Five minutes later, the same thing. The item never reached the agent again, so
no failure comment was even written, and only a human deleting the branch by
hand could break the loop.

Two of the three paths already handled this. TJ-1522 covered the remote version:
a push rejected by a stale remote branch force-pushes when no PR is open. The
clone path uses `checkout -B`, which creates or resets, so it never had the
problem. The worktree path used `worktree add -b`, which only creates.

## Public surface

```ts
export function worktreeAddArgs(
  dir: string,
  branch: string,
  baseBranch: string,
  mode?: "create" | "attach",
): string[];
```

The argv for `git worktree add`, after the `worktree` subcommand's own
executable and the `-C <repo>` that selects the repository. Extracted as a pure
function for the same reason `dockerBuildArgs` is: the interesting decision is
which flags get used, and that should be checkable without a git repository.

## `worktreeAddArgs`

**Create mode** (the default, and what `undefined` means) returns:

```
["worktree", "add", "-B", branch, dir, baseBranch]
```

`-B`, not `-b`. Git documents the difference as "create a new branch" versus
"create or reset a branch", and reset is the behavior a retry needs. This is the
same call the clone path already makes with `checkout -B`.

Resetting is safe here, and for a stronger reason than the remote case. A
factory branch is namespaced by `[output].branch_prefix`, and one left behind by
a failed run holds at most a commit that was never pushed and that nobody has
seen. The retry's commit is the one that matters. Where TJ-1522 needed an
open-PR check before overwriting, nothing local has been published at all.

`-B` does not make provisioning reckless. Git still refuses when the branch is
checked out in another worktree, and that refusal must survive: a concurrent run
owns that branch, and stealing it would corrupt both runs. The fix is for
litter, not for contention.

**Attach mode** returns:

```
["worktree", "add", dir, branch]
```

Unchanged, and deliberately so. Attach exists to check out a branch that already
exists (a PR's head, for the respond pass). `baseBranch` is not part of the
argv, matching its documented meaning: ignored when the mode is attach.


## Acceptance criteria

- Create mode returns exactly `["worktree", "add", "-B", branch, dir, baseBranch]`.
- Attach mode returns exactly `["worktree", "add", dir, branch]`.
- An omitted mode (`undefined`) behaves as create mode.
- Provisioning over a branch an earlier run left behind succeeds instead of
  failing with "a branch named ... already exists".

## Must

- Use `-B` in create mode, never `-b`.
- Place the flags first, then the path, then the commit-ish, in that order.
- Pass every value as its own argv element, verbatim, including values
  containing a space, a quote, a dollar sign, or a newline.
- Return a fresh array on every call, leaving the caller's strings untouched.
- Return the same argv for the same arguments, every time.

## Must not

- Must not include `baseBranch` anywhere in the attach-mode argv.
- Must not include `-B`, `-b`, or any other flag in the attach-mode argv.
- Must not quote, escape, trim, or otherwise rewrite any value.
- Must not concatenate two values into one element, and must not emit an
  element that is not one of the literals or one of the given values.
- Must not use `--force`, which would take a branch checked out in another
  worktree; a concurrent run owns that branch and git's refusal is wanted.

## Behavior

- The returned argv is intended to follow `git -C <repo>`, so it starts at the
  `worktree` subcommand rather than at `git`.
- Create mode's argv is 6 elements; attach mode's is 4.

## Values are argv elements, never a shell string

Each value is its own element, because the command is spawned directly rather
than through a shell. A directory or branch containing a space, a quote, or a
`$` is passed through as-is and stays one argument. Nothing is quoted, escaped,
or rewritten, and no value is ever concatenated with another.

The order matters and is fixed. `git worktree add` takes its flags first, then
the path, then the commit-ish, and a swapped path and commit-ish is a different
command, not a stylistic variant.

## `provision`, in create mode

Provisioning over a branch an earlier run left behind now succeeds, and the
workspace it returns starts from `baseBranch`, not from wherever the stale
branch pointed. A retry that inherited the failed attempt's tip would be
building on work that was never reviewed and never pushed.

A branch checked out in another worktree still fails provisioning, with git's
own message, rather than being taken.

## Unaffected

Attach mode, the clone path, and teardown. Teardown still removes the worktree
without deleting the branch: making provisioning tolerant of the leftover is the
fix, rather than making teardown delete a branch that may be holding the run's
own committed work.

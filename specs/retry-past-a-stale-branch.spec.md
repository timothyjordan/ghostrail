# Spec: a retry gets past a branch an earlier run left behind (TJ-1522)

Source of intent: a real retry that could not push, observed while verifying
TJ-1518 through TJ-1520. Written from that failure report and the intended
behavior.

## Problem

A factory branch name is derived from the item id, so every attempt at an item
uses the same name. When a run fails **after** the push (the missing PR label
was one way in; any post-push failure does it), the remote branch survives with
that run's commit on it.

The next run for the same item provisions a fresh workspace, branches from the
base branch, and produces a different commit. Its push is then rejected:

```
 ! [rejected]  ghostrail/tj-1278-... -> ghostrail/tj-1278-... (fetch first)
error: failed to push some refs to '...'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally.
```

One post-push failure therefore wedges that item permanently: every later
attempt runs the agent, passes the gate, and dies at the push, until a human
deletes the branch by hand. The expensive work is redone and thrown away each
time.

## Behavior

When the publish step's push is rejected, `openPullRequest` decides whether the
branch is safe to overwrite, rather than failing outright.

- It first asks the host whether an **open PR** exists for that head branch.
- **No open PR: force-push.** The branch is a factory branch nothing has
  reviewed, holding a commit no one has been shown. Overwriting it is how the
  retry gets to do its job, and the agent's new commit is the one that matters.
  The PR then opens as normal.
- **An open PR exists: fail, and say so.** A human is involved with that branch.
  The error names the PR number and its url, and tells the operator that the
  respond pass, not a fresh run, is what should carry the work forward. Nothing
  is overwritten.
- **A push that failed for any other reason is left alone.** Only a
  non-fast-forward rejection is recoverable this way; a missing remote, a
  permission failure, or a broken network must surface as itself, with git's own
  message. Retrying those as a force-push would replace a good error with a
  confusing one.
- **The force-push is a plain `--force`, not `--force-with-lease`.** The
  workspace is a fresh clone that never fetched the diverged branch, so it holds
  no remote-tracking ref for the lease to check, and `--force-with-lease` would
  refuse. The open-PR check is the real safety gate here, and it happens before
  anything is overwritten.

## Unaffected

The respond pass. It commits onto the branch of a PR it just read, so its push
is an ordinary fast-forward; nothing about it changes, and it never
force-pushes.

The first attempt at an item, which pushes a branch the remote does not have.
That path is untouched: the rejection handling only runs when a push actually
fails.

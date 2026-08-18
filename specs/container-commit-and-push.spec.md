# Spec: a container run can commit and push (TJ-1519)

Source of intent: two consecutive failures of a real `ghostrail run` against the
container backend, once the staging bug in
`specs/stage-without-exclude-pathspec.spec.md` stopped hiding them. Written from
those failure reports and the intended behavior.

## Problem

With staging fixed, a green run died at the commit:

```
commit failed (no changes to commit?): Author identity unknown

*** Please tell me who you are.
...
fatal: unable to auto-detect email address (got 'root@c6b8fd99b34b.(none)')
```

A fresh container has no `user.name` or `user.email`, and git refuses to commit
without them. Nothing in ghostrail set one, and the image did not either.

Past that, the run died at the push:

```
git push -u origin ghostrail/tj-1278-... failed:
fatal: '/home/timothy/Development/testbotpro' does not appear to be a git repository
```

`provision` clones from `spec.repoPath` and copies the clone into the container.
When `repoPath` is a local directory (the normal case: the factory runs inside
the repo), the clone's `origin` is that host path, which does not exist inside
the container. The clone is deliberate and worth keeping (it is fast and works
offline), so the remote is what has to change.

Both are deterministic for every container-backend run. Neither can happen on
`local-worktree`, which runs as the host user, on the host, in a worktree of the
real repository.

## Behavior

`ContainerBackend.provision` prepares the workspace so the publish step's three
git commands (stage, commit, push) all work by the time it returns.

### A git identity

- It sets `user.name` and `user.email` inside the container.
- The identity is the factory's own: `ghostrail` and
  `ghostrail@users.noreply.github.com`. The factory really is the author of the
  commit; the human's attribution comes from merging the PR.
- **`--system`, not `--global`**, for the same reason as `safe.directory`: the
  agent runs with `HOME` redirected at the staged Claude profile, so a `--global`
  write lands in a file nothing reads. `--system` is also the lowest-precedence
  scope, so an image or repo that configures its own identity still wins.
- **Only when the image has git**, and a failure with git present fails
  provision and tears the container down, exactly as the `safe.directory` step
  does.
- `docker/factory.Dockerfile` sets the same identity, so a freshly built image is
  correct on its own. The provision-time step is what matters for correctness:
  an image built before this change works as soon as the CLI is upgraded.

### A pushable origin

- When `repoPath` is a local directory with an `origin` remote, the workspace's
  `origin` is set to **that repository's own origin URL** before the clone is
  copied into the container.
- The push then authenticates through the image's baked `gh` credential helper
  from the forwarded token, which is what the token-free clone in
  `src/backend/git-credentials.ts` was already designed for.
- **When `repoPath` is already a URL, nothing changes.** Reading the source
  repo's origin fails for a non-directory, and the clone's origin is already the
  URL the push needs.
- **When the source repo has no `origin`, nothing changes.** There is no better
  URL to offer, and the push fails with git's own message rather than one
  ghostrail invented.

## Unaffected

`local-worktree` needs neither step: it runs as the host user, whose git identity
is already configured, in a worktree of the real repository, whose `origin` is
already the real remote. Nothing about that backend changes.

## Verified

In a real `ghostrail-factory:local` container holding a clone of a real repo,
after `provision` returns:

| check | result |
| --- | --- |
| `git config --system --get user.name` / `user.email` | `ghostrail` / `ghostrail@users.noreply.github.com` |
| `git remote -v` | the source repo's GitHub https URL, not the host path |
| the staging sequence, then `git commit` | exit 0, commit authored by `ghostrail` |
| `git push --dry-run origin <branch>` | exit 0 against the real remote |

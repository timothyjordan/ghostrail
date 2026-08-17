# Spec: container safe.directory (TJ-1515)

Source of intent: TJ-1515. Written from the failure report and the intended
behavior.

## Problem

Every container-backend run failed at the publish step:

```
git add -A -- . :(exclude).ghostrail failed: fatal: detected dubious ownership
in repository at '/work'
```

The factory image runs as **root** (uid 0). `docker cp` **preserves host
ownership**, so the copied-in repo at `/work` belongs to the host user's uid,
typically 1000. Git's `safe.directory` protection then refuses to operate on a
repository owned by a different user than the caller.

Reproduced: container `id -u` is `0`, `stat -c %u /work/.git` is `1000`, and
`git status` in `/work` fails with exactly the message above. Applying
`git config --system --add safe.directory /work` makes both `git status` and the
failing `git add` succeed.

This is deterministic for any host uid other than 0, which is essentially every
user. It went unnoticed because the agent stage was failing earlier for
unrelated reasons; once the agent succeeds, this is the next wall.

## Behavior

`ContainerBackend.provision` marks the workspace safe for git.

- It runs `git config --system --add safe.directory <CONTAINER_WORKDIR>` inside
  the container.
- **Ordering is load-bearing.** It happens after the repo is copied in and
  before provision returns, so no git command can run first. In particular it
  must not be deferred to the first `exec`, because the gate and the publisher
  both reach for git immediately.
- **`--system`, not `--global`.** The agent runs with `HOME` redirected at the
  staged Claude profile, so a `--global` write lands in a file nothing reads.
- **The exact workdir, not a wildcard.** `safe.directory '*'` would disable the
  protection for every repository in the container; the one path ghostrail
  copies into is sufficient.
- **Only when the image has git.** A container image is contractually required to
  provide only a shell, since the clone happens on the host and is copied in; the
  conformance default (`alpine:3`) has no git at all. Provision therefore checks
  for git first and skips the config when it is absent. Refusing to provision an
  image without git would break a backend that otherwise works, and when git is
  absent nothing inside the container can use it, so there is nothing to make
  safe.
- **A failure with git present fails provision.** Every later git step depends on
  it, so it tears the container down and throws, with a message naming the
  directory and carrying git's own stderr. Swallowing it would only move the
  confusion to the publish step, which is where this bug was first seen.

## Unaffected

`local-worktree` needs no equivalent. It runs as the host user on host-owned
files, so git raises no ownership objection. Nothing about that backend changes.

## The image

`docker/factory.Dockerfile` sets the same config, so a freshly built image is
correct on its own. The provision-time step is what matters for correctness,
though: it means an image built before this change works as soon as the CLI is
upgraded, with no rebuild required. Both are intentional, and the backend is the
one under test.

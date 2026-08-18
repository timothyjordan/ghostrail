# Spec: stage the agent's work without an exclude pathspec (TJ-1518)

Source of intent: the failure report from a `ghostrail run` against a repo whose
`.gitignore` lists the scratch dir. Written from that report and the intended
behavior, not from the implementation.

## Problem

A run that got all the way to a green gate failed at the publish step:

```
TJ-1278: errored, resetting: git add -A -- . :(exclude).ghostrail failed:
The following paths are ignored by one of your .gitignore files:
.ghostrail
hint: Use -f if you really want to add them.
```

The publisher stages with one command, `git add -A -- . :(exclude).ghostrail`.
The exclusion is there for a good reason: a bare `git add -A` sweeps
`.ghostrail/result.json` (and any staged artifacts) into every factory PR.

But git reads `:(exclude)<path>` as an explicit pathspec naming that path. When
the path is ignored, `git add` prints "The following paths are ignored by one of
your .gitignore files" and **exits 1**, even though the caller asked for the
path to be left out rather than added. The staging itself is correct; only the
exit code is wrong, and the publisher treats a nonzero exit as a failed run.

Reproduced on git 2.53.0 (host) and 2.39.5 (the factory image), in a repo with
`.ghostrail/` in `.gitignore`:

| command | exit |
| --- | --- |
| `git add -A -- .` | 0 |
| `git add -A -- . :(exclude)docs` (excluding a path that is not ignored) | 0 |
| `git add -A -- . :(exclude).ghostrail` | **1** |

So the trigger is precise: the excluded path is itself gitignored. This hits
every repo that does the sensible thing and ignores the factory's scratch dir,
which is what ghostrail's own scaffolding tells people to do. It went unnoticed
because the two repos in the test suite do not ignore it, and because earlier
publish-step bugs (dubious ownership, TJ-1515) were failing first.

## Behavior

Staging is **two git invocations**, not one:

1. `git add -A -- .` stages everything in the workspace.
2. `git reset -q -- .ghostrail` drops the scratch dir from the index.

The result is the same set of staged paths the single command intended, with no
dependence on whether the repo ignores the scratch dir.

- **Nothing under the scratch dir is ever committed**, whether the repo ignores
  it (git never staged it) or not (the reset unstages it).
- **`reset`, not `rm --cached`.** If a repo genuinely tracks a path under
  `.ghostrail`, `rm --cached` would stage its **deletion** into the factory's PR.
  `reset` restores that path's index entry from HEAD, so a tracked scratch file
  is left exactly as the branch already had it.
- **Both commands must succeed.** A failed `reset` means the scratch dir is still
  staged, so continuing would commit it. The publisher already throws on a
  nonzero git exit; the respond pass now does the same rather than letting the
  commit proceed.
- **Order is load-bearing.** The reset only means anything after the add.

## Cases the behavior must hold for

| workspace state | staged result |
| --- | --- |
| scratch dir present, listed in `.gitignore` | work staged, scratch absent |
| scratch dir present, not ignored | work staged, scratch absent and left untracked |
| no scratch dir at all | work staged, no error |
| a path under the scratch dir tracked in HEAD and modified | work staged, the tracked scratch path left unstaged, **not** deleted |
| unborn HEAD (no commits yet) | work staged, scratch absent, no error |

The last row matters only as a guarantee that the reset never needs a resolvable
HEAD. Verified on both git versions above.

## Unaffected

The scratch dir itself, its contents, and every other publish step. The commit
message, the push, and the PR are unchanged. Nothing about how the agent writes
`.ghostrail/result.json` or how the respond pass writes `.ghostrail/feedback.md`
changes; only the staging command does.

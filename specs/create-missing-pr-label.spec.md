# Spec: create the PR label when the repo does not have it (TJ-1520)

Source of intent: the fourth and last failure of a real `ghostrail run` against
the container backend, once the three fixes in
`specs/stage-without-exclude-pathspec.spec.md` and
`specs/container-commit-and-push.spec.md` let a run reach the PR step. Written
from that failure report and the intended behavior.

## Problem

With staging, the commit, and the push all working, the run died on the last
command it had left to run:

```
gh pr create --base main --head ghostrail/tj-1278-... --title ... --body ...
--label ghostrail --repo timothyjordan/testbotpro failed:
could not add label: 'ghostrail' not found
```

A GitHub label is a per-repository object. It is not created on first use, and
`gh pr create --label` refuses a name the repo has never seen. The target repo
had only the nine labels GitHub ships with a new repository.

Two things make this worse than a normal setup error:

- **The whole run is lost at the last step.** The agent has already run, the
  gate has already gone green, and the branch is already pushed. Everything
  expensive is done and paid for; only the PR is missing.
- **`gh` validates before it creates.** No PR is opened and then left unlabeled,
  so there is nothing half-done to clean up, but there is also nothing to show
  for the run.

The label is not decoration. `ghostrail respond` finds factory PRs by listing on
it (`gh pr list --label ghostrail`), so a PR opened without the label is one the
respond pass will never revisit.

## Behavior

`GhHost.openPr` creates each label in the spec before it opens the PR.

- For every label in the spec, it runs `gh label create <name> --color <color>
  --description <description>` first, scoped to the same `--repo` as every other
  `gh` call.
- **Never `--force`.** A label the repo already uses keeps its own color and
  description; ghostrail's are only ever applied to a label it creates itself.
- **"Already exists" is the normal outcome.** From the second run onward the
  create fails for that reason, and so does the loser of a race between two
  concurrent runs. Neither is an error.
- **The create's exit code is ignored.** `gh pr create` is the authority on
  whether the PR can be opened: it either succeeds, or it reports the real
  problem (a token that cannot write labels, say) in its own words. Failing in
  the create would replace a good message with a worse one, and would newly
  fail runs where the label already exists but creating it was not permitted.
- Ordering is load-bearing: every label is created before `gh pr create` runs.

## Unaffected

The PR itself. Base, head, title, body, draft flag, and the `--label` arguments
are unchanged, as is every other `gh` command. A repo that already has the label
sees one extra failed `gh label create` per PR and nothing else.

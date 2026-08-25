# Spec: a respond pass continues its item's run row (TJ-1665)

Source of intent: TJ-1665. Written before the implementation.

## Problem

TJ-1653 put the respond pass in the run store, and it mints a fresh `runId`
per pass. A row is a fold over the events sharing a `runId`, so every respond
pass produces a new row: a PR that has been through three rounds of review
feedback reads on the board as four unrelated runs sitting next to each other,
one of which happens to have opened the PR.

That is the wrong shape. A respond pass is not new work. It is more work on the
item that already has a row: same branch, same PR, same tracker issue, often
the same agent doing more of the same job. The board should show one item whose
state moved, not a pile of siblings.

Triage is the opposite case and does want a row per pass, because each triage
pass claims a different item. See TJ-1666.

## Behavior

### Finding the row to continue

`findRunIdForPr(rows, prNumber)` returns the `runId` of the row that already
covers a pull request, or undefined when there is none. Pure, so the rule is
testable without a store.

- A row matches when its `prNumber` equals the PR. The fix loop sets it via
  `pr_opened` when it opens the PR, so the row that opened this PR matches.
- With more than one match, the most recently active wins, ordered by
  `finishedAt ?? startedAt` and falling back to the row's position when neither
  is set. Multiple matches are the ordinary case after this lands only for
  stores written before it (each old respond pass left its own row), so the
  rule just needs to be deterministic and to prefer the freshest.
- Rows with no `prNumber` never match, whatever else they carry.

### What the respond pass emits

With an existing `runId`, the pass emits **only what adds information**:

- `agent_finished`, which respond did not emit at all before this. A respond
  pass ran an agent and spent money that showed up nowhere; now it lands on the
  item's row.
- `outcome`, carrying the respond state (`responded`, `blocked`, `noop`,
  `failed`).

It deliberately does **not** re-emit `claimed` or `pr_opened` onto a row that
already has them. `claimed` would overwrite the row's `itemId` and `title` with
respond's own (`PR-123`, `respond to PR #123`), destroying the identity of the
item the row is actually about. `pr_opened` would rewrite fields with the
values they already hold.

With no existing row (a PR opened by hand, or one whose run predates the
store), the pass mints a `runId` and emits the full sequence exactly as it does
today, including `claimed` and `pr_opened`. Respond is never invisible: a
missing row is a reason to create one, not a reason to skip recording.

### Telling a continued row apart

The row's state is what says a respond pass touched it: `responded` is a state
no other pass produces. The row's `kind` is **not** overwritten, because the
row still belongs to the pass that created it, and relabelling a fix-loop row
as `respond` would lose that.

### Cost accumulates

`applyEvent` currently overwrites `costUsd`, `tokensIn`, and `tokensOut` from
each `agent_finished`. On a continued row that would mean a respond pass's cost
replacing the fix run's, so the row would understate what the item cost.

They accumulate instead: each `agent_finished` adds to the running total. For
every row written until now this is a no-op, because a fix-loop or triage run
emits exactly one `agent_finished`, and adding to an absent total yields that
same value. On a continued row it gives what the field should always have
meant: total spend on this item.

### The conflict-resolving merge pass

The same rule applies to the `resolve conflicts and merge` flow. It provisions
a workspace and runs an agent exactly like the comment-answering pass, and it
is the last thing that happens to the item, not a separate item. It continues
the item's row on the same terms: reuse the existing `runId` and emit only
`agent_finished` and `outcome`, or mint one and emit the full sequence when the
PR has no row.

This revises the decision TJ-1653 shipped in 0.18.0, where the merge pass took
its own `runId` and its own `itemId` (`PR-<n>-merge`) to stay "distinct from
the comment-answering pass on the same PR". Distinct rows per pass is exactly
what TJ-1665 exists to undo. The `itemId` is still set when the pass has to
create a row, so a merge pass on a PR the store has never seen is still
labelled for what it is.

## Unaffected

- The fix loop and the triage pass, which each still mint a `runId` per item.
- `RunRow`'s shape, the store's API, and the board and dashboard renderers.
- The watermark, the ignore list, and the merge-command flow.
- A respond pass with no event sink wired in, which records nothing.

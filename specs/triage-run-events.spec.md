# Spec: triage runs on the board and the dashboard (TJ-1666)

Source of intent: TJ-1666. Written before the implementation.

## Problem

A triage pass claims an issue, provisions a workspace, runs an agent against
it, and creates sub-issues. It emits no run events at all, so none of that
reaches the run store. The per-repo board and the cross-ghostrail dashboard
both read that store, so a triage pass is invisible on both: no row while it
runs, no row when it finishes, no record of what it cost or that it failed.

The fix loop has emitted events since the store existed. Triage is the only
pass that produces real work (sub-issues) and leaves no trace of it.

## Behavior

### The events a triage pass emits

`TriageDeps` gains an optional `events?: EventSink`, exactly as `LoopDeps` has
one. When it is absent nothing is recorded and behavior is unchanged, which is
what keeps every existing caller and test working.

Each item gets its own `runId` (a UUID, generated per item, as the fix loop
does) and therefore its own row. A triage pass is new work on a new item, so a
new row per triaged item is right. (Respond is the opposite case: it continues
work on an item that already has a row. See TJ-1665.)

Per item, in order:

1. `claimed`, immediately after the claim succeeds, carrying `itemId`, the
   item's `title`, and `kind: "triage"`. Emitted after the claim, not before:
   an item whose claim was lost was never worked and should not leave a row.
2. `provisioned`, after the workspace exists, with the backend kind and the
   triage branch name.
3. `agent_finished`, after the agent returns, with its status and (when the
   agent reported one) its `costUsd`.
4. `outcome`, once, with the pass's final state for that item.

No `pr_opened`, ever: `applyTriagePlan` creates sub-issues and never opens a
pull request. No `gate_step`: triage runs no gate.

### `kind`

`claimed.kind` and `RunRow.kind` already exist and are set by nobody. This is
what they are for: which pass produced the row. Triage sets `kind: "triage"`.
The fix loop keeps setting nothing, so an absent `kind` continues to mean the
fix loop and no existing row changes meaning.

### Outcome state and summary

`TriageResult.state` is already `split | noop | failed`, distinct from the fix
loop's `done`, so a triage row can never be read as a completed fix. The
`outcome` event carries that state verbatim.

The summary says what the pass produced, because a triage row has no PR link
to speak for it:

- `split`: how many sub-issues were created, and their identifiers.
- `noop`: no summary (the reason lives on the tracker comment).
- `failed`: the error, in the `error` field, as the fix loop does.

### Failure paths

Every path that returns a `TriageResult` emits exactly one `outcome`, including
the `catch` that resets the item after an unexpected throw. A row that stops at
`claimed` means the process died mid-run, which is the signal the board's
in-progress state exists to show.

Recording is best-effort throughout: a sink that throws is swallowed and the
pass continues, the same rule the fix loop follows. Losing a row must never
lose the work.

## Unaffected

- `applyTriagePlan` and the shape of `TriageResult`.
- The fix loop's events, and every row already in a store.
- The board and dashboard renderers: a triage row is an ordinary row, and both
  already render rows whose `prUrl` is absent.

# Spec: epics and dependencies (TJ-1638)

Source of intent: the Linear issue "Epics and dependencies" (TJ-1638). Written
from that description and the current behavior of `LinearSource.listEligible`
and the triage decomposition flow (`specs`-adjacent: `src/triage/apply.ts`,
which already creates sub-issues under a parent and links them with Linear
`blocks` relations via `dependsOn`), not from the implementation added for this
issue.

## Problem

`ghostrail triage` already splits a large issue into ordered sub-issues and
records their `dependsOn` ordering as Linear `blocks` relations
(`src/triage/apply.ts`). But `ghostrail run`'s eligibility query
(`LinearSource.listEligible`) only ever looks at issues that directly carry the
factory's configured label(s) (`[source].eligible.labels`). It has no notion of
an issue's parent, and no notion of a blocking relation, so:

- A sub-issue created by triage under a "factory"-tagged parent (an epic) is
  invisible to `run` until a human manually assigns it, even once its
  blockers are done. The issue asks for exactly this: once an epic carries the
  factory label, the factory should work through its issues itself, one at a
  time, in the order their dependencies allow.
- Nothing stops the factory from picking up a sub-issue whose blocker is
  neither tagged for this factory nor part of a tagged epic. Blindly running it
  would very likely error against work the factory has no visibility into (a
  human's own issue, another team's epic, etc). The issue asks for this to be
  a hard stop: raise it as a tracker comment and hand the issue to a human
  instead of guessing.

## Behavior

Scope: an issue is **in the factory's scope** when it carries every label in
`[source].eligible.labels`, or its parent issue does. (When `eligible.labels`
is empty, nothing is out of scope — there is no label to test against, so this
feature is inert and `listEligible` behaves exactly as before.)

`LinearSource.listEligible()`:

- Still queries issues that directly match the eligible filter (team, project,
  state, assignee, labels) exactly as before — call these **roots**.
- For each root, also fetches its child issues (Linear sub-issues) and, for
  every root and every child, which open issues block it (a `blocks` relation
  whose blocked side is this issue) and whether each blocker is done
  (`completed` or `canceled` workflow state).
- **A root with no children** is eligible exactly as before, subject to its own
  blockers (below). This keeps a plain, non-epic factory issue unaffected.
- **A root with one or more children is treated as an epic**, not as a directly
  workable item: the epic itself is never returned by `listEligible`, and its
  eligibility is decided per child instead. A child is a candidate when it
  passes the same `state` and `assignee` checks the top-level filter would
  apply (client-side, since Linear's children connection isn't itself
  filtered), and is not already `completed` or `canceled`. It does not need the
  factory label itself — it inherits scope from its (tagged) epic.
- **Dependency gating**, applied to every candidate (root-without-children or
  eligible epic child):
  - No incomplete blockers → the item is eligible, in the order discovered.
  - One or more incomplete blockers, all of them in scope → the item is
    withheld this tick (not returned, no error). It naturally becomes eligible
    on a later tick once its blockers complete.
  - At least one incomplete blocker that is **not** in scope → the item is
    **not** returned as eligible. Instead, `listEligible` itself: claims it (so
    it leaves the eligible pool and isn't re-flagged every tick), comments on
    it naming the out-of-scope blocker, and reassigns it to a human via the
    same path a `blocked` agent outcome uses
    (`Source.reassignToHuman`) — mirroring how `runTick` already routes a
    `blocked`/`noop` outcome back to a person rather than leaving it stuck
    silently assigned to the bot.

## Unaffected

- `Source`/`TriageSource`/`WorkItem` — no interface change. The shape of a
  returned `WorkItem` is unchanged.
- `ghostrail triage` and `src/triage/apply.ts` — unaffected; this issue
  consumes the `blocks` relations triage already creates, it does not change
  how they're created.
- A factory config with `eligible.labels = []`, or a repo where no eligible
  issue has children: `listEligible` returns exactly what it did before this
  change (verified by keeping every existing `LinearSource` test green
  unmodified).
- `claim`, `comment`, `reassignToHuman`, `reset` and the rest of `LinearSource`
  are unchanged; the new behavior only calls them, on items it discovers
  itself.

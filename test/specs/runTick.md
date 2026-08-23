# runTick

Run one factory tick against injected adapter ports.

Signature: `runTick(deps: LoopDeps, config: GhostrailConfig): Promise<TickResult>`
where `TickResult = { lockAcquired: boolean; results: RunResult[] }` and each
`RunResult = { itemId: string; state: RunState; prUrl?: string; gate?: GateResult; summary?: string; error?: string }`
with `RunState = "done" | "blocked" | "failed" | "noop" | "skipped"`.

`deps` supplies `repoPath` (the source git repo path) and the ports `source`,
`backend`, `agent`, `gate`, `publisher`, `lock`, and optional `logger`. The
engine performs every side effect through these ports and owns no
tracker/git/agent specifics. The `backend` is the five-verb backend
(`provision`, `exec`, `stream`, `teardown`); the loop calls `provision` and
`teardown` and hands the backend to the agent and gate.

## Locking

- **Lock not acquired -> nothing runs.** If `lock.acquire()` resolves `false`,
  return `{ lockAcquired: false, results: [] }`, do not call `source.listEligible`
  or any other port, and do not call `lock.release`.
- **Lock acquired -> always released.** If `lock.acquire()` resolves `true`,
  `lock.release()` is called exactly once before returning, even if processing
  throws.

## Discovery and the item cap

- Items come from `source.listEligible()`.
- At most `config.guardrails.maxItemsPerRun` items are processed, taken from the
  front of the eligible list, in order. Extra eligible items are ignored.
- `results` has one entry per processed item, in the same order, and each
  `result.itemId` equals the item's `id`.

## Per-item routing

For each processed item:

- **Claim lost.** If `source.claim(item)` resolves `false`, the result is
  `{ state: "skipped" }` and the backend is not provisioned, the agent is not
  run, and nothing is torn down for that item.
- **Claim held.** Otherwise `backend.provision(item, config.factory.baseBranch)`
  is called, then `source.listComments(item)`, then `agent.run({ item, workspace })`,
  and the outcome is routed:
  - When `listComments` resolves a non-empty array, its rendered form is
    written into the workspace at `.ghostrail/comments.md` before `agent.run`
    is called, so a re-run after a `blocked` hand-off sees the bot's own past
    question next to the human's reply. An empty array writes nothing. A
    rejection is caught, logged, and treated as no comments — it does not fail
    or reset the item.
  - **noop** -> `source.comment` (what happened, carrying the outcome's `reason`
    when it has one), then `source.reassignToHuman` are called; result state
    `"noop"`, with `summary` set to the reason when there is one; no PR is
    opened. `source.reset` is NOT called: returning the item to the eligible
    pool would have the next tick claim it and noop again indefinitely.
  - **blocked** -> `source.comment` (the questions), then
    `source.reassignToHuman` are called; result state `"blocked"`.
    `source.reset` is NOT called: a specific person now owns the open question.
  - **failed** -> `source.comment` (the error), then `source.reset` are called;
    result state `"failed"`.
  - **done** -> see gating below.
- **Teardown.** For every item that was provisioned (claim held), whatever the
  outcome, `backend.teardown(workspace)` is called. It is NOT called for a
  skipped item.

## Gating a done outcome

- **With a gate** (`config.gate.commands` is non-empty): `gate.run(workspace)` is
  called.
  - If the gate does not pass, `source.comment` and `source.reset` are called and
    the result state is `"failed"` with `gate` populated. No PR is opened.
  - If the gate passes and `config.output.openPr` is true,
    `publisher.openPullRequest` is called and the result is state `"done"` with
    `prUrl` set (and `gate` populated).
  - If the gate passes and `config.output.openPr` is false, no PR is opened and
    the result is state `"done"` (with `gate` populated, no `prUrl`).
- **Without a gate** (`config.gate.commands` is empty): the gate is not run; if
  `config.output.openPr` is true a PR is opened and the result is `"done"` with
  `prUrl`, otherwise the result is `"done"` with no `prUrl`.

## Errors and safety

- If any port call for an item throws (e.g. `provision` or `agent.run` rejects),
  `source.reset` is attempted for that item, the result is state `"failed"` with
  an `error` message, teardown is still attempted, and the tick continues to the
  next item rather than aborting the whole tick.
- The engine never merges: there is no merge call anywhere, and a green run ends
  at an opened pull request.

## Acceptance criteria

- Returns a `TickResult`; `results.length` equals the number of processed items.
- Processing one item's failure does not prevent later items from being
  processed.

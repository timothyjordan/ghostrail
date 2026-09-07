# Spec: resolve conflicts and merge on command (TJ-1645)

Source of intent: TJ-1645. Written before the implementation.

## Problem

Concurrency (TJ-1588) makes it common for several factory PRs to be open
against the same base branch at once. Each was branched before the others
landed, so once one merges, the rest are behind and GitHub reports them as
conflicting. Nothing in ghostrail resolves that: a human has to pull the
branch, rebase or merge by hand, and push, for every PR that drifts.

`[output].auto_merge` is not the fix. It is a standing, repo-wide switch, and
per `SPEC.md` it stays false: "the human gate is the merge." What is missing is
a **per-PR, human-issued** instruction: a comment that means "I've looked at
this PR, resolve its conflicts and merge it," scoped to that one PR, issued by
a human at the moment they decide it. `auto_merge` is unaffected by this spec
and stays false.

There is no single industry-standard phrase for this. Bot ecosystems each
invented their own ChatOps verb (Mergify's `@mergifyio merge`, bors' `bors
r+`, Prow's `/lgtm`), keyed to a bot account or a slash-command parser neither
of which ghostrail has: it posts through a personal or app token via `gh`, not
a mentionable bot identity, and its comments come from Linear as often as
GitHub. Given that, the trigger is a plain, literal phrase rather than an
`@mention` or a `/command`, so it works identically in a Linear comment and a
GitHub PR comment: **"resolve conflicts and merge"**, matched case-insensitively
as a substring of the comment body.

## Behavior

### Recognizing the command

- `isMergeCommand(body)` is true when `body`, lowercased, contains the literal
  phrase `"resolve conflicts and merge"`. It is a plain substring test: no
  regex escaping surprises, no word-boundary edge cases to get wrong. A comment
  can say more around it ("Looks good, resolve conflicts and merge please") and
  still trigger.
- The same watermark and self/marker filtering the respond pass already applies
  decides whether the comment is *new*: authored by a human (not a self login),
  not carrying the ghostrail marker, and newer than the PR's watermark. A
  command comment that is old, self-authored, or already answered does not
  re-trigger.
- The command is recognized in either source the respond pass already reads: a
  GitHub PR comment, or a comment on the PR's linked tracker issue.

### What happens when it fires

For a PR whose fresh comments include the command:

1. Attach a workspace to the PR's head branch (the same `mode: "attach"` the
   ordinary respond flow uses).
2. Fetch the configured base branch and merge it into the PR branch
   (`git merge origin/<base> --no-edit`).
   - **No conflicts** (fast-forward, a clean merge commit, or already
     up to date): proceed straight to step 4. If a new commit was created,
     push it to the PR branch first.
   - **Conflicts**: go to step 3.
3. Ask the configured agent to resolve the conflicts left by the merge, using
   the same `Agent`/`AgentConfig`/`Guardrails` the respond pass uses for
   ordinary feedback, with a dedicated instruction (not the human's comment
   text) telling it to resolve the conflicted files and nothing else.
   - The agent's `done` outcome is committed (completing the in-progress merge
     commit) and pushed. A commit that produces no change (the agent made no
     edits) is treated as a failure of this attempt, not silently as a noop.
   - A `blocked`, `failed`, or `noop` outcome ends the attempt: nothing is
     pushed, no merge happens, and the reason goes back to the PR as a marked
     comment.
4. Once the PR branch carries the base branch's tip with no unresolved
   conflicts, merge the pull request itself. A failure here (a required check
   still pending, branch protection, ...) is reported as its own outcome,
   distinct from a conflict-resolution failure: the branch was already brought
   up to date and pushed, and the comment says so rather than reporting a bare
   failure with nothing to show for it.
   - The merge waits for the forge to have seen the commit this pass pushed,
     identified by that SHA rather than by a fixed delay. A forge computes
     mergeability asynchronously and answers about the previous head until it
     finishes, so merging immediately after the push gets a settled, confident
     answer about the conflicted state this pass just fixed. That is exactly
     how TJ-1684 failed: three seconds after pushing the resolution, GitHub
     still reported the PR as conflicting, and the flow gave up on a PR that
     was by then mergeable.
   - Waiting ends when the forge reports that SHA as the head *and* has a
     settled answer for it. A still-computing answer (GitHub's `UNKNOWN`) is
     not settled; a conflicting answer about the new head is, and the merge
     then fails with the forge's own reason.
   - The wait is bounded, and running out of time does not skip the merge: it
     attempts it anyway and lets the merge report why it failed. Everything
     being waited on is the forge being slow, and refusing to try would turn a
     slow answer into a worse outcome than the bug being fixed.
   - Nothing pushed means nothing to wait for. A branch already up to date with
     the base merges without a wait.
5. Post one marked PR comment naming the outcome (merged with conflicts
   resolved, merged cleanly, resolved-and-pushed-but-not-merged, or why it
   stopped before getting that far).

The PR's respond watermark advances past the triggering comment in every case
(success, blocked, failed) so a comment that already fired is never
re-triggered — the same rule the ordinary respond flow already follows for its
own comments.

A PR whose fresh comments include the command is handled **only** by this
flow for that tick, even if the same comment batch also contains ordinary
feedback text; the two are not merged into one agent run.

### Concurrency: one at a time, regardless of `[guardrails].concurrency`

Two conflict-resolution-and-merge attempts running at once could each
merge the base into their own branch, then both merge into the base — the
second attempt now conflicts with the first's own merge commit, which is
exactly the failure mode this feature exists to fix. So:

- Every PR whose fresh comments carry the command is pipelined at a hardcoded
  concurrency of **1**, however high `[guardrails].concurrency` is set. Only
  one such PR is ever mid-flight (workspace provisioned, conflict resolution
  running, or merge in progress) at a time.
- PRs *without* the command are unaffected: they still run the ordinary
  respond flow at the configured concurrency, concurrently with whichever
  merge-command PR (if any) is currently being processed.

## Unaffected

- `[output].auto_merge`. It is a different, repo-wide, always-false switch;
  this feature never reads or sets it.
- The ordinary respond flow (answering feedback comments, committing, pushing,
  never merging) for any PR whose fresh comments do not contain the command.
- `GitHubPublisher`, which still only opens PRs and never merges.

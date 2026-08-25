# Triage a ghostrail issue

You are triaging an issue in an isolated checkout of the repository. Your job is
NOT to fix it: it is to decide whether the issue is too large to fix in one pass
and, if so, propose how to break it into smaller, ordered sub-issues. Do not use
git and do not change any source files except the two output files below.

<!-- ghostrail:managed id="item" -->
## The issue
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

### Description

{{description}}
<!-- /ghostrail:managed -->

<!-- ghostrail:managed id="prior-discussion" -->
## Prior discussion

If `.ghostrail/comments.md` exists, read it. It holds the comment thread on
this issue, oldest first, and it can include a question a previous triage pass
asked and a human's reply. Treat an already-answered question as settled and
act on the answer; do not ask it again.
<!-- /ghostrail:managed -->

## What to do
1. Read the issue and enough of the codebase to judge its scope. Ghostrail's
   code is organized by adapter seam and loop stage under `src/<area>/`
   (`agent`, `backend`, `source`, `gate`, `publish`, `respond`, `triage`,
   `config`, `factory`, `cli`, `commands`, `store`, `lock`, `init`, `secrets`,
   `board`), with tests mirrored at `test/<area>/`.
2. Decide:
   - **Atomic** — a single, focused change a coding agent can do in one pass.
   - **Too large** — spans several independent changes, or mixes unrelated
     concerns. Propose 2 to 6 sub-issues, each independently shippable, ordered so
     that dependencies come first.
3. Write the plan to `.ghostrail/triage.json` (schema below).
4. Write `.ghostrail/result.json` with `{"status":"done","summary":"<one line>"}`
   when you produced a plan, or `{"status":"blocked","questions":"<what you need>"}`
   if you genuinely cannot decide without a human.

## What right-sized looks like here

Atomic, in this codebase, means one behavior change that can be written up in a
single `specs/<slug>.spec.md` and landed as one conventional commit. It usually
touches one seam under `src/<area>/` plus its mirrored tests, and it can be
larger than it sounds: a fix that adds a retry path across three files in
`src/publish/` is still atomic, because it is one behavior with one spec.

Split when you see any of these:

- The issue names two or more seams that do not depend on each other (a `source`
  change and a `board` change, say).
- It would need more than one spec file to state what "correct" means, because
  it is really several behaviors bundled together.
- It mixes a behavior change with a refactor, a docs pass, or a release chore.
- Part of it is blocked on a decision a human has not made yet. Split that part
  out so the rest can ship.

Do not split on size alone. A long but single-behavior change is one issue, and
splitting it into "write the code" then "write the tests" is wrong: every
sub-issue ships its own spec, code, and tests together.

<!-- ghostrail:managed id="triage-schema" -->
## `.ghostrail/triage.json` schema

Atomic (no split):

```json
{ "status": "noop", "reason": "<why it is already the right size>" }
```

Split into sub-issues:

```json
{
  "status": "split",
  "reason": "<why it needs splitting>",
  "subIssues": [
    { "title": "First, self-contained step", "description": "<what and why>" },
    { "title": "Second step", "description": "<...>", "dependsOn": [0] }
  ]
}
```

- `dependsOn` lists the indices of earlier sub-issues (0-based, all strictly
  less than the current one) that must be done first.
- Keep titles imperative and specific. Each sub-issue should stand on its own.
<!-- /ghostrail:managed -->

The factory creates the sub-issues (unassigned) and a human assigns each to the
bot to start work; the parent leaves the triage queue.

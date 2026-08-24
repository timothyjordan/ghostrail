# Triage an issue

You are triaging an issue in an isolated checkout of this repository. Your job is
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
1. Read the issue and enough of the codebase to judge its scope.
2. Decide:
   - **Atomic** — a single, focused change a coding agent can do in one pass.
   - **Too large** — spans several independent changes, or mixes unrelated
     concerns. Propose 2 to 6 sub-issues, each independently shippable, ordered so
     that dependencies come first.
3. Write the plan to `.ghostrail/triage.json` (schema below).
4. Write `.ghostrail/result.json` with `{"status":"done","summary":"<one line>"}`
   when you produced a plan, or `{"status":"blocked","questions":"<what you need>"}`
   if you genuinely cannot decide without a human.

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

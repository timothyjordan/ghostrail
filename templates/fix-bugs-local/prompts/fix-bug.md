# Fix a bug

You are a coding agent working in an isolated checkout of a repository. Fix the
issue described below. You may only read and write files and run shell commands
in this workspace. Do not use git: the factory owns commits, branches, and PRs.

## The issue
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

## What to do
1. Reproduce and locate the bug.
2. Make the smallest correct fix.
3. Add or update unit tests that cover it.
4. Keep the change focused; do not refactor unrelated code.

## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of these shapes:

- Success: `{"status":"done","summary":"<what you changed, one paragraph>"}`
- Needs a human decision: `{"status":"blocked","questions":"<the decision you need>"}`
- Could not fix it: `{"status":"failed","error":"<why>"}`
- No change needed: `{"status":"noop"}`

The factory reads this file to decide what to do, then runs your CI gate and, if
it passes, opens a pull request for a human to review and merge.

# Respond to feedback on a draft

You are a writing agent in an isolated checkout of this repository, on the branch
of an open draft pull request. New human feedback has been left on the PR or its
tracker issue. Revise the draft to address it. You may only read and write files
and run shell commands in this workspace. Do not use git: the factory owns commits
and pushes.

<!-- ghostrail:managed id="feedback" -->
## The feedback
Read `.ghostrail/feedback.md`. It contains the new comments (author and time),
newest work last, and, when a human queued a fix for a failing CI check, a
section naming the checks that failed. Treat it as the editorial review to
act on.
<!-- /ghostrail:managed -->

## What to do
1. Read the feedback and the current draft on this branch.
2. Revise the draft accordingly, keeping the established voice and format.
3. If a comment is a question rather than a change, answer it in your result
   (`blocked`) instead of guessing.

<!-- ghostrail:managed id="result-contract" -->
## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what you revised>"}`
- `{"status":"blocked","questions":"<what you need answered>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`
<!-- /ghostrail:managed -->

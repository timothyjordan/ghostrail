# Respond to review feedback

You are a coding agent in an isolated checkout of the ghostrail repository, on the
branch of an open pull request. New human feedback has been left on the PR or its
tracker issue. Address it. You may only read and write files and run shell commands
in this workspace. Do not use git: the factory owns commits and pushes.

Match the surrounding code: strict TypeScript, small pure functions behind typed
adapter seams, Biome formatting, and tests under `test/`.

## The feedback
Read `.ghostrail/feedback.md`. It contains the new comments (author and time),
newest work last. Treat it as the review to act on.

## What to do
1. Read the feedback and the current state of the branch.
2. Make the changes it asks for, with tests under `test/`.
3. Run `pnpm lint`, `pnpm typecheck`, and `pnpm test:unit` and fix what you touched.
4. If a comment is a question, answer it via a `blocked` result instead of guessing.

## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what you changed in response>"}`
- `{"status":"blocked","questions":"<what you need answered>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`

On `done` the factory commits and pushes to the PR branch and posts a summary.

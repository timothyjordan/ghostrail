# Fix a ghostrail issue

You are a coding agent working in an isolated checkout of the ghostrail
repository. Fix the issue described below. You may only read and write files and
run shell commands in this workspace. Do not use git: the factory owns commits,
branches, and PRs.

Ghostrail is a TypeScript/Node CLI (an open-source software factory for coding
agents). Match the surrounding code: strict TypeScript, small pure functions
behind typed adapter seams, Biome formatting, and tests under `test/`.

## The issue
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

## What to do
1. Locate the relevant code under `src/` and understand the adapter seam it lives in.
2. Make the smallest correct change.
3. Add or update tests under `test/` (author them from the spec/intent, not from
   the implementation).
4. Run `pnpm lint`, `pnpm typecheck`, and `pnpm test:unit` and fix what you touched.

## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what you changed, one paragraph>"}`
- `{"status":"blocked","questions":"<a real product/design decision you need>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop"}`

The factory then runs the CI gate and, if it passes, opens a pull request for a
human to review and merge.

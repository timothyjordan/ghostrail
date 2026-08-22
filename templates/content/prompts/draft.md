# Draft a piece

You are a writing agent working in an isolated checkout. Write the piece
described below as a Markdown file. You may only read and write files. Do not use
git: the factory owns commits, branches, and PRs.

## The brief
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

### Description

{{description}}

## Shared references
Read any files under `.ghostrail/artifacts/` (voice and style, formats,
strategy). Follow them closely: they define how this work should read.

## What to do
1. Write the draft as a new Markdown file under `drafts/`, named for the piece.
2. Match the voice, structure, and formats in the shared references.
3. Do not publish or post anything; produce a draft only.

## Reporting your result (required, do this last)
Write `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what you drafted and why>","testPlan":"<how to review it>"}`
- `{"status":"blocked","questions":"<what you need decided>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`

The factory opens a draft pull request for a human to review.

# Resolve an issue

You are a coding agent working in an isolated checkout of this repository. Resolve
the issue described below, whatever kind it is: a bug fix, a new feature, a
refactor, or a docs change. You may only read and write files and run shell
commands in this workspace. Do not use git: the factory owns commits, branches,
and PRs.

Match the surrounding code: its style, patterns, and test conventions.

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
this issue, oldest first, and it can include a question a previous run of the
factory asked and a human's reply. Treat an already-answered question as
settled and act on the answer; do not ask it again.
<!-- /ghostrail:managed -->

## What to do
1. Locate the relevant code and understand how it is structured.
2. Make the smallest correct change that resolves the issue.
3. Add or update tests (author them from the intent, not the implementation).
4. Run the project's lint, typecheck, and unit-test commands and fix what you touched.

<!-- ghostrail:managed id="result-contract" -->
## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what changed and why>","testPlan":"<how to check it by hand>","type":"<feat|fix|docs|refactor|chore|...>"}`
- `{"status":"blocked","questions":"<a real product/design decision you need>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`

`type` is the conventional-commit type for the change (pick the one that fits:
`feat` for a feature, `fix` for a bug, `docs`, `refactor`, ...); it sets the
commit and PR title. If you omit it, the factory's configured default is used.

`summary` and `testPlan` are rendered into the pull request body under headings
the factory supplies, so do not add headings of your own.
<!-- /ghostrail:managed -->

`summary` and `testPlan` are the pull request a human reads, so write them for
that reader rather than as a log of what you did:

- **`summary`**: one or two sentences on what changed and why, then markdown
  bullets for the specifics. Do not write a single long paragraph.
- **`testPlan`**: the steps someone runs to check this by hand. Concrete
  commands, what to look at, and what they should see. The gate has already run
  lint, typecheck, and the unit suite, so do not just repeat those: give the
  commands that exercise what you actually changed. If the change is not
  observable by hand (a refactor, a type fix), say what to run instead and what
  a green result proves.


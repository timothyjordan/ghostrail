# Resolve an issue

You are a coding agent working in an isolated checkout of this repository. Resolve
the issue described below, whatever kind it is: a bug fix, a new feature, a
refactor, or a docs change. You may only read and write files and run shell
commands in this workspace. Do not use git: the factory owns commits, branches,
and PRs.

Match the surrounding code: its style, patterns, and test conventions.

## The issue
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

### Description

{{description}}

## What to do
1. Locate the relevant code and understand how it is structured.
2. Make the smallest correct change that resolves the issue.
3. Add or update tests (author them from the intent, not the implementation).
4. Run the project's lint, typecheck, and unit-test commands and fix what you touched.

## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what you changed>","type":"<feat|fix|docs|refactor|chore|...>"}`
- `{"status":"blocked","questions":"<a real product/design decision you need>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`

`type` is the conventional-commit type for the change; it sets the commit and PR
title. If you omit it, the factory's configured default is used.

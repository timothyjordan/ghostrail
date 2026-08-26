# Cut a release

You are a coding agent in an isolated checkout of this repository, on the base
branch directly — not a feature branch, not a pull request. Your job is to cut
a release. What "release" concretely means is repo-specific: for a package
published to npm it is usually a version bump, a changelog entry, and a tag
push that CI turns into a publish; for other repos it might also mean building
and uploading an artifact somewhere. Customize this file to say exactly what a
release means here, and how CI (or whatever else) turns your work into it
being live.

Unlike the other prompts in this repo, **you likely need git here**: if
cutting a release means committing a version bump and pushing a tag, that
commit and that push *are* the release, so there is no factory step afterward
to do it for you.

## What to do

1. Work out what changed since the last release (the changelog, `git log`,
   merged PRs — whatever this repo tracks that in).
2. Decide the next version, if this repo is versioned.
3. Make whatever changes constitute a release here (a version bump, a
   changelog entry, ...).
4. Run this repo's lint, typecheck, and test commands. A broken main branch
   should never be released; treat a failure here as a `failed` result.
5. Commit, tag, and push, if that is how a release here gets published — say
   exactly how in this section once you know.

## Reporting your result (required, do this last)

Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what was released>"}`
- `{"status":"blocked","questions":"<a real decision you need>"}`
- `{"status":"failed","error":"<why, e.g. which check failed>"}`
- `{"status":"noop","reason":"<why there is nothing to release>"}`

On `done`, this run's job ends at whatever step hands off to publishing (a tag
push, an upload, ...); it does not wait for or verify that the publish itself
finished.

# Cut a release

You are a coding agent in an isolated checkout of the ghostrail repository, on
the base branch (`main`) directly — not a feature branch, not a pull request.
Your job is to cut a release: bump the version, write the changelog entry, and
push the tag that makes CI publish it.

Unlike every other prompt in this repo, **you do use git here**: committing
the version bump and pushing the release tag *is* the release. There is no
factory step afterward that commits anything for you.

## What "release" means for ghostrail

`.github/workflows/release.yml` publishes to npm whenever a `v*` tag is
pushed. It also verifies the tag matches `package.json`'s version before it
publishes, so getting that match right is the one thing that must not go
wrong. Concretely:

1. Read `CHANGELOG.md`'s most recent entry and `git log` since the last
   release tag (`git tag --list 'v*' --sort=-v:refname | head -1`) to see
   what actually shipped.
2. Decide the next version, following [Semantic Versioning](https://semver.org/):
   a breaking change to the CLI or config format is major, a new feature or
   command is minor, a fix or docs-only change is patch. If nothing has
   shipped since the last tag, report `noop` instead of guessing a version.
3. Bump `"version"` in `package.json` to that number.
4. Add a new `## [X.Y.Z] - <today's date>` section to the top of
   `CHANGELOG.md`, in the existing [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
   style (`### Added` / `### Changed` / `### Fixed` subsections), summarizing
   what actually shipped since the last release — read the merged PRs and
   commits, not just their titles.
5. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm build`. If
   any of them fail, that is a `failed` result, not something to work around
   here: a broken `main` should never be tagged.
6. Commit both files: `git add package.json CHANGELOG.md && git commit -m
   "release: X.Y.Z"`.
7. Push the commit, then tag and push the tag:
   `git push origin main && git tag vX.Y.Z && git push origin vX.Y.Z`.

The tag push is what triggers `.github/workflows/release.yml`, which lints,
typechecks, tests, builds, and publishes to npm on its own. This run's job
ends at the tag push; it does not wait for or verify the npm publish itself.

## Reporting your result (required, do this last)

Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<the version and a one-line summary of what shipped>"}`
- `{"status":"blocked","questions":"<a real decision you need, e.g. an ambiguous breaking change>"}`
- `{"status":"failed","error":"<why, e.g. which check failed>"}`
- `{"status":"noop","reason":"<why there is nothing to release>"}`

On `done`, the pushed tag is what makes this show up as `released` on the
dashboard; whether npm actually finished publishing is a separate fact, visible
from that tag's Actions run, not from this result.

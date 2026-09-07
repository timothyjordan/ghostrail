# Spec: which comment authors the respond pass ignores (TJ-1667)

Source of intent: TJ-1667. Written before the implementation.

## Problem

The respond pass acts on a comment unless one of two things is true: the body
carries the `<!-- ghostrail -->` marker, or the author is in `selfLogins`. The
marker stops the self-loop (ghostrail posts through a personal token, so its
own comments are authored by a human login). `selfLogins` is the only defense
against every other bot that comments on a PR.

`selfLogins` has one source: the `GHOSTRAIL_SELF_LOGINS` environment variable,
read in `cmdRespond` and nowhere else. No config key, no default, no
validation, and no mention in any documentation.

The Linear GitHub integration posts a linkback comment on every factory PR,
authored by `linear`, whose body is the issue's own description. It carries no
marker and, by default, matches no self login. So the first respond pass on a
Linear-backed factory hands the agent the issue description as if a human had
asked for it, once per open PR. Every Linear-backed factory hits this.

## Behavior

### Where the list comes from

`resolveIgnoredAuthors({ sourceKind, configured, env })` returns the author
logins the respond pass ignores, as the **union** of three sources:

1. **Built-in defaults for the source kind.** A `linear` source always has the
   Linear bot commenting on its PRs, so `linear` is ignored without anyone
   configuring it. `BUILT_IN_IGNORED_AUTHORS` maps a source kind to its
   defaults; a kind with no entry contributes nothing.
2. **`[respond].ignore_authors`** in `ghostrail.toml`, a list of strings. A
   list of bot logins is plain config, not a credential, so this is its home.
   It applies whether or not the rest of the `[respond]` section is set.
3. **`GHOSTRAIL_SELF_LOGINS`**, comma-separated. It keeps working exactly as
   it does today, because it is what existing setups have set.

Union, not override: each source only ever adds. There is no way to un-ignore
a built-in default, which is deliberate. The Linear linkback is the issue's own
description, never review feedback, so acting on it is never what the user
wanted.

Every entry is trimmed and lowercased, empties are dropped, and duplicates
collapse. Order is first-seen across the three sources in the order above, so
the result is stable and explainable rather than sorted into an arbitrary
shape. Matching itself is already case-insensitive in `selectNewComments`; the
lowercasing here is what makes the dedupe correct.

`parseAuthorList(value)` is the comma-splitting half on its own: split on `,`,
trim, drop empties. An undefined or blank value is an empty list.

### Config surface

`[respond].ignore_authors` is an optional array of strings. `RespondConfigSection`
carries it as `ignoreAuthors: string[]`, defaulting to `[]` when the key is
absent. A non-array value, or an array holding a non-string, is a config error
at `respond.ignore_authors`, reported like every other config error rather than
silently ignored.

The `[respond]` section stays optional, and `ignore_authors` does not make
`prompt` any less required when the section is present.

### Scaffolding

`ghostrail init` seeds `ignore_authors = ["linear"]` into the `[respond]`
section of a template whose source is `linear`, so a new factory carries the
setting visibly rather than relying on the built-in default. A template with a
non-Linear source seeds nothing.

### Doctor

`checkRespondIgnoreAuthors(facts)` reports on the setup's exposure:

- **pass** when the resolved list is non-empty, naming what is ignored.
- **warn** when the list is empty and the source is one with a known bot
  (`sourceKind` has a `BUILT_IN_IGNORED_AUTHORS` entry). This is only
  reachable if the built-in default was somehow lost, so it names the fix:
  set `[respond].ignore_authors`.
- **warn** when the list is empty and open factory PRs carry comments from an
  author that is neither the user nor ghostrail. The detail names the authors
  seen, because the fix is to add exactly those logins.
- **pass** when the list is empty and no such comments exist: nothing to
  filter, nothing to warn about.

The check is pure: it takes the resolved list, the source kind, and the set of
comment authors seen on open factory PRs, and returns a `DoctorCheck`.

## Unaffected

- `GHOSTRAIL_MARKER` and the marker check in `selectNewComments`. The marker
  remains the mechanism that stops ghostrail from answering itself.
- The watermark. It advances to the newest comment that survived filtering,
  which is what it does today. A filtered comment never moves it, and a PR
  whose only new comments were filtered stays a `noop` with no watermark
  written. Adding an author to the ignore list therefore does not retroactively
  mark anything as handled.
- The merge-command flow (TJ-1645). A `resolve conflicts and merge` comment
  from an ignored author is ignored, exactly like any other comment from that
  author, because filtering happens before the command check.

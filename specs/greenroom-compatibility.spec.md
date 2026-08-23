# Spec: keeping a ghostrail's config and prompts out of the working repo (greenroom compatibility)

Source of intent: TJ-1594. Written before the implementation.

## Problem

`ghostrail init` scaffolds `ghostrail.toml` and `prompts/*.md` into the repo it
configures, and every command (`run`, `watch`, `respond`, `triage`, `start`,
`ls`) reads them from there. For a public repo that is a leak: the prompts
describe how the factory is told to work, and the config can name a Linear
team, a project, or other internal detail nobody wants sitting in a public
`git log` forever.

The issue asks for something in the spirit of Jesse Robbins' "Greenroom" tool:
a way to keep those files in a private location, separate from the repo they
configure, while still being able to run the factory normally. Three things
are asked for specifically: a way to set this up from the start, a way to
switch an already-initialized repo to it later, and a way to actually run once
switched.

Ghostrail already keeps secrets out of the repo this way (a global file plus
an optional repo-local `.ghostrail.env`, precedence repo > global > ambient
environment) and already lets `--config` point at a `ghostrail.toml` living
anywhere. What is missing is: (1) commands other than `run`/`watch`/`respond`/
`triage` have no way to find a config that is not at `<repo>/ghostrail.toml`,
so `ghostrail ls`, `ghostrail start`, and friends would report a correctly
greenroomed repo as unconfigured; and (2) the agent's prompt file is read
*from the provisioned workspace* (a fresh `git worktree`/clone), not from the
host, so a prompt that is never committed to the repo's own history is
invisible to the run no matter where `ghostrail.toml` itself is read from.

"Install time" in the issue is `ghostrail init` here: ghostrail's `install`
command sets up the CLI binary once per machine, while `init` is the per-repo
scaffolding step, which is the one this decision actually belongs to.

## Vocabulary

- **Greenroom directory**: a directory outside the working repo that holds a
  `ghostrail.toml` and its `prompts/`, managed as the operator sees fit
  (a private git repo, a dotfiles checkout, or nothing versioned at all).
  Ghostrail does not create or manage a git repository there itself.
- **Pointer file**: `.ghostrail-config`, one line at the repo root naming the
  greenroom directory. Absolute, or relative to the repo.

## Behavior

### Resolving config outside the repo

- A repo config resolves, in order: `<repo>/ghostrail.toml` if present, else
  `<greenroom dir>/ghostrail.toml` where `<greenroom dir>` is read from
  `<repo>/.ghostrail-config`, else "no config". `<repo>/ghostrail.toml`
  winning when both exist keeps a plain, non-greenroomed repo's behavior
  exactly as it is today: nothing here changes what already works.
- This resolution is used everywhere a command today reads
  `<repo>/ghostrail.toml` directly for status or metadata purposes:
  `ghostrail ls`'s health check, the display name and agent timeout used to
  render a `ghostrail start` service unit, and `ghostrail board`'s repo name
  fallback. A greenroomed repo reports "ok" from `ghostrail ls`, gets a
  correct service unit from `ghostrail start`, and needs no extra flags for
  either.
- `run`/`watch`/`respond`/`triage`'s existing `--config`/`-c` flag continues to
  take precedence: an explicit `--config <path>` is used as given, whether or
  not it resolves, exactly as before. The pointer file is consulted only when
  `--config` was not given (the default `ghostrail.toml`) and
  `<repo>/ghostrail.toml` does not exist.
- A `.ghostrail-config` naming a directory with no `ghostrail.toml` in it is
  the same as no pointer file: resolution falls through to "no config", and
  existing "cannot read config file" / "no config" error paths are unchanged.

### Resolving prompts outside the repo

- When the config actually used for a run was found outside the repo (its
  directory is not the repo path), the agent's prompt file — `[agent].prompt`,
  or `[respond].prompt` / `[triage].prompt` when those sections are used — is
  read from the host filesystem, relative to that directory, instead of from
  the provisioned workspace. This is what makes a prompt that is never
  committed to the repo's history reachable by a run at all, for every
  backend (`local-worktree`, `container`, and a fresh clone), since none of
  them carry untracked host files into the workspace they provision.
- When the config used for a run is the repo's own `<repo>/ghostrail.toml`
  (the default, non-greenroom case), prompt resolution is completely
  unchanged: still read from the provisioned workspace via the backend, never
  from the host. A repo not using a greenroom directory sees no behavior
  difference at all, including for `respond`'s attach-mode runs against an
  existing PR branch, where the workspace's own (possibly branch-specific)
  prompt content must still win.
- A prompt file that cannot be read from the greenroom directory on the host
  fails the run the same way a missing in-workspace prompt does today: a
  `failed` outcome naming the path that could not be read. Nothing falls back
  to also checking the workspace.

### `ghostrail init <template> --greenroom [<path>]`

- Scaffolds `ghostrail.toml` and `prompts/` into `<path>` instead of into the
  repo, with the same skip-unless-`--force` and provenance-manifest behavior
  `init` already has, just rooted at `<path>`.
- `<path>` defaults to `<global config dir>/greenroom/<repo key>` (the same
  identity-derived key `stateDirFor` already uses), so a bare `--greenroom`
  needs no path to be usable, and running it again on a machine that already
  knows this repo lands in the same place.
- Writes `<repo>/.ghostrail-config` naming the resolved `<path>`, and prints
  it along with a reminder that the pointer file is host-specific and should
  not be committed (ghostrail does not edit `.gitignore` on a target repo for
  this any more than it does for `.ghostrail.env`; it only says so).
- When the repo already has its own `ghostrail.toml` and/or `prompts/` (a
  repo set up before switching to a greenroom, or a plain `init` run
  earlier), those repo-local copies are removed after a successful scaffold
  into `<path>`, along with the repo's own provenance manifest — this is the
  "switch to it later" path the issue asks for, and it is the same flag as
  the "from the start" path, distinguished only by whether the repo had
  local files to begin with. A `prompts/` directory left empty by the removal
  is removed too; one left non-empty (something else lives there) is not.
- Mutually exclusive with `--diff` and `--update`: both already mean
  something specific about comparing against or carrying forward the
  *template* shipped with this CLI, which is an orthogonal question to where
  the resulting files are written, and combining them is refused rather than
  guessing an order.
- Registration (`ghostrail ls`'s registry entry) still keys on the repo path
  and identity as it always has; only where the config is read from changes.

## Unaffected

- `install` gains no new flag or offer. The issue's "flag at install time" is
  satisfied by `init --greenroom`, per the vocabulary note above about what
  `install` vs. `init` each already own.
- Secrets (`.ghostrail.env`, the global `secrets.env`) are untouched: they
  already live outside the repo and this change does not alter their
  resolution or precedence.
- The container and local-worktree backends' `provision()` is unchanged; no
  new field is added to `ProvisionSpec`. Prompt content reaches a greenroomed
  run through a host-side read in the agent adapter, not through anything
  copied into the provisioned workspace.
- A repo not using `--greenroom` and never writing a `.ghostrail-config` file
  sees no change anywhere: every resolution path above falls through to
  exactly what it does today.
- `ghostrail init <template> --diff` still walks the *template's* file list
  against the repo (or, unaffected by this change, is never pointed at a
  greenroom directory); it is not extended to understand `.ghostrail-config`.

# Ghostrail: open source software factory for coding agents

Keep your coding agent but put it on rails. One config file turns any repo into a guardrail-bound software factory: isolated runs, CI-mirrored gates, hard spend caps, and a human merge gate.

Ghostrail finds eligible work in your tracker, isolates each item, runs a sandboxed headless coding agent that only writes files, gates the result against a mirror of your CI, and opens a pull request. It never merges automatically. That stays your call.

> **Status: pre-alpha.** The config-driven loop, GitHub Issues and Linear sources, headless coding agent connectors (`claude-code`, `codex`, `antigravity`, `muse`), `local-worktree` and `container` backends, the CI gate, the `[review]` green-gate loop, the git publisher, `respond`, `triage`, `learn`, `release`, the run store, and the local board all ship today. See [`SPEC.md`](./SPEC.md) for the design.

## Why

A software factory is thin glue over three primitive layers: where work comes from, what agent does the work, and where the work runs in isolation. Most people rebuild that glue per repo. Ghostrail extracts it once, so the tracker, the agent job, the gate, and the isolation backend are all configuration:

- **Config-driven.** A [`ghostrail.toml`](./docs/config.md) plus a prompt file is the whole factory.
- **Pluggable backends.** `local-worktree` and `container` (one disposable container per run) ship first-class; Firecracker, E2B, and remote sandboxes are planned adapters behind the same five-verb interface.
- **Pluggable agents.** Headless `claude-code`, `codex`, `antigravity`, and `muse` connectors ship behind the `[agent]` seam.
- **Local by default.** The quickstart runs on your own hardware with zero cloud infrastructure. Remote isolation backends are opt-in.
- **Human merge gate.** `auto_merge` defaults to false. A person owns every merge.

## Quickstart

```bash
npx ghostrail install         # CLI + skill, then offers to set up your credentials
ghostrail init code           # or: ghostrail init content
ghostrail doctor              # probe config, credentials, agent, and tracker
ghostrail run                 # one tick: claim, isolate, run, gate, open PRs
ghostrail respond             # fold new human PR comments back into branches
ghostrail dashboard           # watch runs at http://127.0.0.1:5051/
```

`ghostrail run` does one tick and exits; `ghostrail watch --interval <dur>` and `ghostrail start --interval <dur>` run ticks on a loop. See the [overview](docs/index.md), [setup guide](docs/setup.md), [dashboard guide](docs/board.md), and [how a tick works](docs/ticks.md).

## Configuration reference

`ghostrail.toml` is the whole factory: one file, one table per adapter seam. Configuration layers merge as `defaults < ~/.config/ghostrail/settings.toml < ghostrail.toml < ~/.config/ghostrail/repos/<repo-key>/config.toml` (with `[telemetry].enabled = false` in any layer winning). Run `ghostrail config --effective` to inspect merged values and layer provenance.

For every validated table, key, type, default, and connector capability (`[factory]`, `[source]`, `[agent]`, `[backend]`, `[gate]`, `[guardrails]`, `[output]`, `[review]`, `[respond]`, `[triage]`, `[learn]`, `[release]`, `[retention]`, `[telemetry]`, and top-level `artifacts`), see the [full configuration reference](docs/config.md).

Here is a minimal working `ghostrail.toml` for a code factory (note that top-level keys like `artifacts` must appear before the first `[table]` header in TOML):

```toml
artifacts = ["style-guide"]     # optional: top-level keys go above [factory]

[factory]
name = "fix-bugs"
base_branch = "main"

[source]
kind = "linear"                 # linear | github-issues
team = "ENG"
project = "myproject"
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]
kind = "claude-code"            # claude-code | codex | antigravity | muse
prompt = "prompts/resolve-issue.md"

[backend]
kind = "local-worktree"         # local-worktree | container

[gate]
commands = ["pnpm install --frozen-lockfile", "pnpm lint", "pnpm typecheck", "pnpm test:unit"]

[output]
open_pr = true
auto_merge = false
```

## Credentials

Ghostrail reads its credentials from two dotenv-style files before every `run`,
`watch`, `respond`, `triage`, `learn`, and `release`:

| File | Scope |
| --- | --- |
| `~/.config/ghostrail/secrets.env` | every factory on your account |
| `.ghostrail.env` in the repo you point `-C` at | that one factory |

Precedence is repo, then global, then the ambient environment, so a value in a
file beats an exported variable of the same name. Nothing has to go in your
shell profile.

`ghostrail install` offers to create this file for you at the end of a fresh
install. You can also do it any time:

```bash
ghostrail secrets-setup            # report what it would add, change nothing
ghostrail secrets-setup --write    # create it (mode 600), then open your $EDITOR
```

It is append-only and safe to re-run: existing values are never rewritten, keys
you added yourself are left alone, and a second run adds nothing. Run it again
after upgrading and it tops the file up with placeholders for any credential a
newer ghostrail has learned to read. Add `--no-edit` to skip the editor.

Uncomment only the lines you need. Leave the rest commented, because an
uncommented empty value overrides, and therefore blanks out, a working
credential from your environment.

### `LINEAR_API_KEY` (required for `linear` source)

The tracker credential for Linear sources (`[source].kind = "linear"`). Repositories using `[source].kind = "github-issues"` do not need `LINEAR_API_KEY` for `run`, `watch`, `respond`, `triage`, `learn`, or `doctor`. Ghostrail acts as whoever owns this key: it reads
eligible issues, assigns them, moves their state, comments, and creates
sub-issues during `triage`.

1. Go to [linear.app/settings/account/security](https://linear.app/settings/account/security)
   (**Settings → Account → Security & access**).
2. Under **Personal API keys**, click **New API key**.
3. Name it something you will recognize later, like `ghostrail`.
4. Grant **Write**. Read alone is not enough: ghostrail assigns issues, moves
   them between states, and comments. You do not need **Admin**.
5. Restrict it to the team your factory works in, if your workspace has several.
6. Copy the key (it starts with `lin_api_`) into `LINEAR_API_KEY`.

Linear shows the key once. If you lose it, delete that key and make a new one.

### `GH_TOKEN` (optional on `local-worktree` if logged into `gh` and `git`)

On the default `local-worktree` backend, Ghostrail reuses your existing
`gh auth login` session and `git` authentication (SSH or a credential helper
such as `gh auth setup-git`) when `GH_TOKEN` and `GITHUB_TOKEN` are unset. Set
`GH_TOKEN` (or `GITHUB_TOKEN` as a fallback; set one, not both) when running in
containers (HTTPS pushes and `[release]` passes), using a dedicated bot account,
or running on a headless host without keyring or SSH agent access.

**The simple option, a classic token.** Go to
[github.com/settings/tokens](https://github.com/settings/tokens) → **Generate
new token (classic)**, set an expiration (90 days is a reasonable default), and
tick the single **`repo`** scope. That covers everything ghostrail does. Add
**`workflow`** only if you expect the agent to edit files under
`.github/workflows/`, since GitHub rejects those pushes otherwise.

**The tighter option, a fine-grained token.** Go to
[github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens)
→ **Generate new token**, set an expiration, select **Only select
repositories** and pick the repo your factory targets, then grant these
repository permissions:

| Permission | Access | Why |
| --- | --- | --- |
| Contents | Read and write | clone the repo, push the factory branch |
| Pull requests | Read and write | open the PR, read its comments in `respond` |
| Issues | Read and write | apply the `ghostrail` label, post PR comments |
| Metadata | Read-only | mandatory, GitHub enables it for you |

Issues is the surprising one. PR labels and PR comments both go through
GitHub's issues API, so a token with only Pull requests write cannot label a PR
or comment on it.

One caveat before you choose fine-grained: `gh` has a
[known issue](https://github.com/cli/cli/issues/9166) where some PR reads fail
with `Resource not accessible by personal access token`, because the CLI asks
for project-card fields no fine-grained permission covers. If `respond` fails
that way, a classic `repo` token is the fix.

For a repo owned by an organization, an org owner may need to approve the token
before it works, and fine-grained tokens can be blocked by org policy entirely.

### Agent auth

On the default `local-worktree` backend (including `systemd --user` services started with `ghostrail start`, which run as your own user), agents with an existing host CLI login (`agy`, `codex login`, `muse`, or `claude` without a `claude-setup` profile) do not require an API key in `secrets.env`. Set credentials below when using metered API billing, a `claude-setup` profile, containers, or a headless host without keyring access:

- **`claude-code` (pick one rail):** `ANTHROPIC_API_KEY` **wins whenever both are set**, so if you mean to bill a subscription, leave the API key commented out and make sure it is not exported in your shell either.
- **`codex`:** `OPENAI_API_KEY` (optional on `local-worktree` if signed in via `codex login`).
- **`antigravity`:** sign in with `agy` or Antigravity App for subscription billing (no env var needed on `local-worktree`), or set `GEMINI_API_KEY` (with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`) or `AGY_ADC_AUTH=true` (after `gcloud auth application-default login`).
- **`muse`:** `MUSE_API_KEY` (optional on `local-worktree` if signed in with `muse`).

**`CLAUDE_CODE_OAUTH_TOKEN`, to bill a Claude Pro or Max subscription.** Run:

```bash
claude setup-token
```

It opens the same browser authorization flow as `/login` and prints a one-year
token to the terminal. It does not save it anywhere, so copy it straight into
`CLAUDE_CODE_OAUTH_TOKEN`. Requires a Pro, Max, Team, or Enterprise plan.
Confirm that automated use fits your plan's terms before running it unattended,
and note that your plan's rolling limits are shared with your claude.ai usage.

**`ANTHROPIC_API_KEY`, to bill metered API usage.** Go to
[platform.claude.com](https://platform.claude.com) → **Settings → API keys** →
**Create key**, and copy it into `ANTHROPIC_API_KEY`. Straightforward billing
and no shared subscription limits, but every run costs tokens.

### Keeping them safe

`secrets-setup` writes the file mode `600` inside a `700` directory, so it is
readable only by you. A few things worth knowing:

- **Never commit one.** A repo-local `.ghostrail.env` belongs in `.gitignore`;
  the scaffolded templates do not add that line for you.
- **Ghostrail redacts values from its CLI output.** Run logs and the JSON a tick
  prints replace any known credential value, and `secrets-setup` prints key
  names only. The run store behind `ghostrail board` keeps metadata rather than
  command output (gate step names, exit codes, PR links), so it has little to
  leak, but it is not passed through the redactor. Treat redaction as a safety
  net, not a reason to paste a key into a terminal.
- **Rotate on the provider, not in the file.** Delete the old key at the source
  so a leaked copy stops working, then paste the new one in.

## The factory image

Only the `container` backend needs one. Both scaffold templates default to
`local-worktree`, which runs in a git worktree on your host with no image and no
Docker, so a first setup usually needs nothing here.

When you do switch to `kind = "container"`, build the toolchain image once per
machine. The agent and the gate run *inside* the workspace, so the container
needs node and pnpm for the gate, git and `gh` to publish, and the Claude CLI for
the agent. The default `alpine:3` has none of them.

```bash
ghostrail image build                  # -> ghostrail-factory:local (fresh --pull --no-cache)
ghostrail image update                 # alias for `ghostrail image build`
ghostrail image build --tag mine:v2    # or your own tag
ghostrail image build --cached         # reuse Docker cache when iterating on the Dockerfile
```

Every build passes `--pull --no-cache` by default so re-running it picks up the
latest base image, `gh`, and `@anthropic-ai/claude-code`, then prints the
installed toolchain versions. The Dockerfile ships inside the npm package, so
this needs no checkout. From a repo checkout, `scripts/build-factory-image.sh`
does the same thing, or pass `--image` to `ghostrail install` to build it during
installation.

Point the config at whatever you built:

```toml
[backend]
kind  = "container"
image = "ghostrail-factory:local"
```

No credentials are baked into the image. They are forwarded per run from your
environment after the secrets files are applied.

## Drive it from your coding agent

`ghostrail skill` installs a `/ghostrail` skill into whichever coding agents you
have configured, so you can work from inside them instead of the shell. The one
worth knowing: **`/ghostrail customize`** reads the repo (stack, CI workflow,
test conventions) and proposes the edits that turn the generic scaffold into a
factory that fits *this* codebase. Also `doctor`, `status`, `init`, `run`,
`respond`, `triage`.

It is idempotent: re-run it to install or update, whichever applies:

```bash
ghostrail skill              # install/update for detected agents
ghostrail skill --project    # commit it with this repo instead of your user config
ghostrail skill --check      # is my copy out of date?
ghostrail skill uninstall    # remove it (never touches another product's skill)
ghostrail self-update        # update the CLI, then its skill
ghostrail uninstall          # interactive removal of services, skill, CLI (+ optional image/data)
```

## Keeping up with template changes

`ghostrail init` records what it scaffolded in `ghostrail.template.json`, so a
later release can tell a file *you* edited apart from one the *template* changed.
Commit that file with the repo.

```bash
ghostrail init code --diff    # read-only: how do my files differ?
```

Each scaffolded file reports as up to date, locally customized, safe to take
(the template moved, yours is untouched), a conflict (both moved), or missing.
For anything that needs a look it prints the exact `diff` command against the
shipped template. It never writes, so it is safe to run at any time.

Scaffolded before this existed? Re-run `ghostrail init` once. It adopts a
baseline for every file that still matches the template exactly, which leaves
only your genuinely edited files unknown.

`ghostrail artifacts` lists the shared references in your global store
(`~/.config/ghostrail/artifacts/`), staged into each run so the same voice and
rules apply across every factory instance.

## Self-hosting and setup

To set up a factory in your own repository (in-repo or in a private greenroom
directory), see [`docs/setup.md`](./docs/setup.md),
[`ghostrail.example.toml`](./ghostrail.example.toml), and the templates in
[`templates/`](./templates/).

## Development

Requires Node 22+ and pnpm (via [corepack](https://nodejs.org/api/corepack.html): `corepack enable`).

```bash
pnpm install
pnpm test:unit   # run the unit tests
pnpm typecheck   # type-check src + tests
pnpm lint        # lint + format check (Biome)
pnpm build       # compile to dist/
```

## Releasing

Releases are automated with [`release-please`](release-please-config.json) inside
[`.github/workflows/release.yml`](.github/workflows/release.yml), so `main`,
GitHub Releases, and npm stay in sync.

1. Merge conventional commits (`feat:` or `fix:`) that touch shipped CLI files
   to `main`. Merges limited to non-CLI directories (such as `website/`,
   `docs/`, `specs/`, `test/`, and `e2e/`, listed in `exclude-paths` in
   [`release-please-config.json`](release-please-config.json)) do not open a
   release PR.
2. Review and merge the Release PR that `release-please` opens (bumping
   `package.json`, `.release-please-manifest.json`, and
   [`CHANGELOG.md`](CHANGELOG.md)).
3. On merge, [`.github/workflows/release.yml`](.github/workflows/release.yml)
   creates the `vX.Y.Z` tag and GitHub Release, verifies the tag matches
   `package.json`, runs lint/typecheck/tests/build, checks the package contents
   (the `bin` shebang, both templates and their prompts, the Dockerfile, and
   that every advertised command appears in `help`), and publishes to npm with
   provenance.

To publish an existing `vX.Y.Z` tag manually as a fallback, trigger the workflow
directly (`release.yml` does not trigger on `push: tags` to avoid duplicate
publish runs when `RELEASE_PLEASE_TOKEN` creates a tag):

```bash
gh workflow run release.yml -f tag=v0.30.0
```

One-time repository setup on GitHub: add an Actions secret named
`RELEASE_PLEASE_TOKEN` containing a fine-grained personal access token scoped to
this repository with **Contents: Read and write** and **Pull requests: Read and
write**, so CI and `roborev` run automatically on Release PRs without bypassing
branch protection.

Auth is npm **Trusted Publishing** (OIDC): the workflow exchanges its GitHub
Actions OIDC token for a short-lived registry token at publish time, so there is
no long-lived `NPM_TOKEN` secret to leak or rotate.

One-time setup on npmjs.com: open the `ghostrail` package → **Settings** →
**Trusted Publisher** → GitHub Actions, and point it at this repository with
workflow filename `release.yml`. Allowed action: `npm publish`.

Provenance (the Sigstore attestation binding a tarball to its source commit and
build) requires a **public** repository, so the workflow gates that flag on
visibility: releases cut while the repo is private publish unattested, and the
first release after it goes public attests automatically. Provenance is
per-version, so earlier versions stay unattested; it cannot be backfilled.

## Telemetry & Privacy

Ghostrail collects minimal, anonymous usage metrics (command names, adapter kinds, OS/Node version, and bucketed durations) via Google Analytics 4 (GA4), with Google Signals and ad personalization disabled. No source code, prompts, file paths, repository names, issue content, error messages, or raw IP addresses are ever collected. Source clones without configured GA4 credentials stay inert. Telemetry is disabled automatically in CI and honors `DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, `ghostrail telemetry disable`, and `[telemetry] enabled = false` in `ghostrail.toml`. See [docs/privacy.md](./docs/privacy.md) for the complete event list and privacy guarantees.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, the Apache-2.0 license, and the DCO `Signed-off-by` policy. To report a security issue privately, see [SECURITY.md](./SECURITY.md).

## License

[Apache-2.0](./LICENSE) (see [NOTICE](./NOTICE)).

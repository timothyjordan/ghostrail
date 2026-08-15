# Ghostrail — open source software factory for coding agents

Config-driven loops, pluggable isolation backends (worktree, container, Firecracker, E2B), and a human merge gate. One light left on, on rails that hold.

Ghostrail turns a repo into a factory by dropping in one config file and one prompt. It finds eligible work in your tracker, isolates it, runs a sandboxed coding agent that only writes files, gates the result against a mirror of your CI, and opens a pull request. It never merges. That stays your call.

> **Status: pre-alpha.** Phase 0 (the MVP that self-hosts and replaces a bespoke bash factory) is complete: the config-driven loop, the Linear source, the claude-code agent, the worktree and container backends, the gate, the git publisher, the respond pass, the run store, and the board all ship. See [`SPEC.md`](./SPEC.md) for the design.

## Why

A software factory is thin glue over three primitive layers: where work comes from, what agent does the work, and where the work runs in isolation. Most people rebuild that glue per repo. Ghostrail extracts it once, so the tracker, the agent job, the gate, and the isolation backend are all configuration:

- **Config-driven.** A `ghostrail.toml` plus a prompt file is the whole factory.
- **Pluggable backends.** `local-worktree` and `container-per-run` ship first-class; Firecracker, E2B, and remote sandboxes are adapters behind the same five-verb interface.
- **Pluggable agents.** Claude Code headless is the day-one agent, behind an `[agent]` seam so other agents can slot in.
- **Local and simple by default.** The quickstart runs on your own hardware with zero infrastructure and no additional cost. Cloud backends and a hosted board are opt-in.
- **Human merge gate.** `auto_merge` defaults to false. A person owns every merge.

## Quickstart

```bash
npx ghostrail install         # CLI on your PATH + the /ghostrail agent skill
ghostrail init code-local     # or: content-loop
ghostrail secrets-setup --write    # scaffold your credentials file, then fill it in
ghostrail run                      # one tick: claim, isolate, run, gate, open PRs
ghostrail respond                  # fold new human PR comments back into branches
ghostrail board                    # watch runs at http://127.0.0.1:4369/
```

## Drive it from your coding agent

`ghostrail skill` installs a `/ghostrail` skill into whichever coding agents you
have configured, so you can work from inside them instead of the shell. The one
worth knowing: **`/ghostrail customize`** reads the repo (stack, CI workflow,
test conventions) and proposes the edits that turn the generic scaffold into a
factory that fits *this* codebase. Also `doctor`, `status`, `init`, `run`,
`respond`, `triage`.

It is idempotent — re-run it to install or update, whichever applies:

```bash
ghostrail skill              # install/update for detected agents
ghostrail skill --project    # commit it with this repo instead of your user config
ghostrail skill --check      # is my copy out of date?
ghostrail skill uninstall    # remove it (never touches another product's skill)
ghostrail self-update        # update the CLI, then its skill
```

## Keeping up with template changes

`ghostrail init` records what it scaffolded in `ghostrail.template.json`, so a
later release can tell a file *you* edited apart from one the *template* changed.
Commit that file with the repo.

```bash
ghostrail init code-local --diff    # read-only: how do my files differ?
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

## Self-host and cutover

Ghostrail builds itself: [`ghostrail.toml`](./ghostrail.toml) +
[`prompts/resolve-issue.md`](./prompts/resolve-issue.md) point the factory at its own repo.
To replace the bespoke bash factories in `echotime`, `tjwrite`, and `research`,
see [`docs/cutover.md`](./docs/cutover.md) and the configs in
[`examples/`](./examples/).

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

Releases publish from CI on a tag, so `main` and npm cannot drift.

1. Bump `version` in `package.json` and add the release to [`CHANGELOG.md`](CHANGELOG.md).
2. Merge that to `main`.
3. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.

[`.github/workflows/release.yml`](.github/workflows/release.yml) then verifies the
tag matches `package.json`, runs lint/typecheck/tests/build, checks the package
contents (the `bin` shebang, both templates and their prompts, the Dockerfile, and
that every advertised command appears in `help`), and publishes with provenance.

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
per-version, so earlier versions stay unattested — it cannot be backfilled.

## License

[Apache-2.0](./LICENSE).

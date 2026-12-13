# Setting up a Ghostrail factory

Ghostrail turns any repository into a config-driven software or content factory: it pulls eligible work from your issue tracker, isolates each item, runs a coding agent, validates the result against your gate commands, and opens a pull request for human review.

## Steps per repo

1. Run `ghostrail init code` (code repos) or `ghostrail init content`
   (content repos) in the repo. This scaffolds `ghostrail.toml` and the full
   prompt set (`prompts/resolve-issue.md`, `respond.md`, `triage.md`) without
   clobbering anything that already exists (use `--force` to overwrite). Then
   adjust `[source]` (GitHub Issues or Linear team/project), the `eligible`
   filter, and `gate.commands` (mirror that repo's CI, in order).
2. Edit the scaffolded prompts to add repo specifics (stack, conventions), rather
   than hand-authoring them. They already emit the `.ghostrail/result.json` the
   factory expects.
3. For content repos, put shared references (voice, formats, strategy, rules)
   in your global store (`~/.config/ghostrail/artifacts/`) once, and list them in
   `artifacts`. They then apply across every content factory without copying.
4. Run `ghostrail doctor` to verify credentials, tools, and config, then run
   `ghostrail run` on a labeled test issue and inspect the run with
   `ghostrail dashboard` (or `ghostrail dashboard -C .` for just this repo).
5. When ready for continuous operation, run `ghostrail start` (or
   `ghostrail watch`) so ticks, PR review responses, triage, and learn passes
   run on a schedule.

## Layered configuration and fork overrides

Ghostrail merges configuration from four layers, lowest to highest precedence:

```text
built-in defaults < ~/.config/ghostrail/settings.toml < ghostrail.toml < ~/.config/ghostrail/repos/<repo-key>/config.toml
```

One exception: `[telemetry].enabled = false` in **any** layer wins (most-restrictive-wins), so a repository or operator opt-out cannot be silently re-enabled by another layer.

The per-repo deployment file (`~/.config/ghostrail/repos/<repo-key>/config.toml`) is never committed to git. Use it to keep operator-specific settings (your tracker, notification handle, local budget, or fork URL) out of a shared `ghostrail.toml`.

If you clone a fork whose committed `ghostrail.toml` still points at an upstream `[factory].source`, Ghostrail refuses to run `run`, `watch`, `triage`, `respond`, `learn`, or `release` and prints the exact deployment path (`~/.config/ghostrail/repos/<repo-key>/config.toml`) and a starter override:

```toml
[factory]
source = "https://github.com/your-org/your-fork.git"

[source]
kind = "github-issues"
repo = "your-org/your-fork"

[review]
notify_assignee = "your-github-handle"
```

If you use Linear instead of GitHub Issues, override `source.team` and `source.project` in `[source]`.

Run `ghostrail config --effective` (or `--json`) to inspect the merged values, see which layer supplied every key, and view the active config paths. Run `ghostrail doctor` to verify fork safety alongside credentials and tools.

## Eligibility: labels vs a bot user

The `[source].eligible` filter is cumulative (team + project + state + label +
assignee all AND together). Two ways to mark work for the factory:

- **A label** (`assignee = "unassigned"`, `label = "factory"`): needs no extra
  account to start with. Note that a label plus a team-only scope is shared across
  repos, so two factories on the same team can see each other's issues unless scoped by
  `project` or `repo`.
- **A bot user** (`assignee = "me"`): create a dedicated Linear user, give the
  factory *its* API key, and enqueue work by assigning issues to it. Each repo's
  bot is a distinct user, so queues never collide, and the audit trail reads as
  the bot. Set a `project` too to scope tighter.

### Epics and dependencies

Both Linear and GitHub Issues support epics and dependency ordering (using native sub-issues and `blocks` / `blocked_by` links). An issue does not have to carry the label itself: if its *parent* issue does (an epic tagged for the factory), each of the epic's sub-issues becomes eligible on its own, in the order their blocking relations allow (matching the sub-issues and dependency links `ghostrail triage` creates when it splits a large issue). The epic itself is never run directly once it has children.

For GitHub Issues, pull requests opened by Ghostrail automatically include a closing keyword (`Closes #<N>` for same-repo issues, or `Closes <owner>/<repo>#<N>` for cross-repo issues) in the PR footer. When the PR targets the repository's default branch, merging it closes the issue on GitHub and unblocks any dependent sub-issues automatically (GitHub only applies closing keywords on merges to the default branch, so if `[factory].base_branch` targets another branch, close the issue manually or wait until the change reaches the default branch).

A sub-issue blocked by another sub-issue of the same epic just waits for its turn. A sub-issue blocked by something outside the factory's scope (not tagged, and not under a tagged epic) is not run blind: the factory claims it, comments naming the blocker, and reassigns it to a human, the same way a `blocked` agent outcome is routed.

On a `blocked`, `noop`, retry give-up, or out-of-scope outcome, Linear hands the issue back to whoever held it just before the bot (from issue history), while GitHub Issues hands it to `source.human_assignee` (or `review.notify_assignee`), a prior human assignee, or the issue author, and leaves it there rather than re-queuing it. In a single-account GitHub setup (where `GH_TOKEN` belongs to the maintainer rather than a separate bot account), set `assignee = "unassigned"`: handback keeps the maintainer assigned, removes `in_progress_label`, and preserves queue labels so both top-level issues and epic sub-issues leave the queue while dependent `blocked_by` issues still treat them as in scope (unassign yourself to re-enqueue after answering). On label-only queues without `assignee = "unassigned"`, handback strips the eligible queue labels from top-level issues (re-add the label to re-enqueue); epic sub-issues require `assignee = "unassigned"` so handback can exclude them without changing the parent epic.

## Running fully ephemeral (no local checkout)

By default the factory operates on a local `--repo`. To run without keeping a
persisted checkout, set a clone source and each tick clones the repo fresh, works
on a throwaway copy, and tears it down. Nothing lingers between runs.

```toml
[factory]
source = "https://github.com/owner/repo.git"   # or "git@github.com:..."

[backend]
kind  = "container"                 # a clean, disposable container per item
image = "ghostrail-factory:local"   # the toolchain image (below)
```

Pair this with the `container` backend and the run is fully isolated: a fresh
clone copied into a fresh container, removed on teardown. The container inherits
nothing from the host, so credentials are forwarded explicitly by name.
Ghostrail forwards shared GitHub credentials (`GH_TOKEN`, `GITHUB_TOKEN`) plus
only the active agent connector's auth environment variables (deliberately
excluding `LINEAR_API_KEY`, because Linear API calls run on the host, and
excluding unrelated agents' credentials), and only for names that are actually
set. Values are read from the environment after the secrets loader has applied
them (precedence: repo `.ghostrail.env` over the global `secrets.env` over the
ambient environment). No secret is baked into the image.

For `claude-code`, the two auth names pick the billing rail: set
`ANTHROPIC_API_KEY` for metered API usage, or `CLAUDE_CODE_OAUTH_TOKEN` (from
`claude setup-token`) to bill a Claude Pro/Max subscription. If both are set the
API key wins, so unset it to use the subscription. The agent never runs
`--bare`, which is what keeps the subscription token usable. For other shipped
connectors, set `OPENAI_API_KEY` (`codex`) or `MUSE_API_KEY` (`muse`). For
`antigravity` in container mode, either configure `"modelProvider": "gemini"` in
the container's `~/.gemini/antigravity-cli/settings.json` with `GEMINI_API_KEY`,
or mount Google Cloud ADC credentials via `[backend].mounts` alongside
`AGY_ADC_AUTH=true` (or use `local-worktree` to reuse your host `agy` login).

The `local-worktree` backend also honors `source`: it clones instead of adding a
worktree, so you still get a disposable copy off a remote without a container.

### The factory image

The agent and the gate run *inside* the workspace, so a container run needs the
toolchain, not a bare shell: node + pnpm (gate), git + gh (publish), and the
Claude CLI (agent). `alpine:3` (the conformance default) has none of these. Build
the factory image once and point `[backend].image` at it:

```bash
ghostrail image build                   # builds ghostrail-factory:local (fresh --pull --no-cache)
ghostrail image update                  # alias for `ghostrail image build`
ghostrail image build --tag mine:v2     # or under your own tag
ghostrail image build --cached          # reuse Docker cache when iterating on the Dockerfile
```

Every build passes `--pull --no-cache` by default so re-running it picks up a
newer base image, `gh`, and `@anthropic-ai/claude-code`, then prints the
installed toolchain versions. The Dockerfile ships inside the npm package, so
this works from an install with no checkout. From a repo checkout,
`scripts/build-factory-image.sh` does the same thing and is what CI uses.

Pushes run on the host from a git bundle of the workspace branch, using a fresh
temporary bare repository and the trusted `origin` URL captured at provision
time. `gh pr create` also runs on the host and targets the repo explicitly with
`--repo owner/repo` (derived from `source`, or the local `origin`), so the PR
opens even with no local checkout.

No token goes in the `source` URL. Ghostrail's own publish, respond, and merge
pushes run on the host from a verified git bundle, so `GH_TOKEN`/`GITHUB_TOKEN`
is not forwarded into agent containers for those pushes. Release passes still
forward `GH_TOKEN`/`GITHUB_TOKEN` to the agent so it can push the release commit
and tags, and the merge flow forwards the token for its pre-agent base-branch
fetch. Both the private-repo clone and HTTPS GitHub pushes in container mode
authenticate on the host with a per-run git credential helper that reads
`GH_TOKEN`/`GITHUB_TOKEN` from the host environment (or use ambient SSH when
`origin` is an SSH URL), so `origin` stays a clean URL. On the `local-worktree`
backend, worktree pushes run directly from the operator's repo with hooks
disabled (preserving repo-local git config such as `core.sshCommand`,
`includeIf` rules, and global credential helpers like `gh auth setup-git`),
while clone-mode (`source`) pushes use the host bundle path with global git
config preserved when neither `GH_TOKEN` nor `GITHUB_TOKEN` is set. Use a plain
`https://github.com/owner/repo.git` as `source`.

A composed ghostrail Claude profile (see `ghostrail claude-setup`) works on
the container path too: it is copied into the container at provision, outside the
repo directory so it can never be committed, and the agent points `HOME` at it
there. A live end-to-end container run requires a machine with Docker, the
built image, and real credentials. `local-worktree` remains the zero-setup default.

## Credentials

Ghostrail reads credentials from two dotenv-style files before every `run`, `watch`, `respond`, `triage`, `learn`, and `release`: the account-level `~/.config/ghostrail/secrets.env` and a repo-local, gitignored `.ghostrail.env`. Precedence is repo, then global, then the ambient environment, so a value in a file wins over an exported variable of the same name.

`ghostrail install` offers to create the global file at the end of a fresh install, and `ghostrail secrets-setup` manages it any time. Without flags it prints what it would add; `--write` creates the file (mode `600`) or tops up an existing one with commented placeholders for every compatible agent (`claude-code`, `codex`, `antigravity`, `muse`) plus GitHub and Linear, then opens it in `$VISUAL` or `$EDITOR`. It is append-only and idempotent; pass `--no-edit` to skip the editor.

```bash
ghostrail secrets-setup            # report only
ghostrail secrets-setup --write    # create or top up, then edit
```

On the default `local-worktree` backend (including background `systemd --user` services started with `ghostrail start`, which run as your own user rather than a separate service account), agents with an existing host CLI login (`agy`, `codex login`, `muse`, or `claude` without a `claude-setup` profile) and GitHub via `gh auth login` + `git` (SSH or a credential helper such as `gh auth setup-git`) inherit your user environment and do not require tokens in `secrets.env`. Note three exceptions:

- A `ghostrail claude-setup` profile redirects `HOME` and `CLAUDE_CONFIG_DIR` to an isolated profile without `.credentials.json`, so `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` is required whenever that profile is active.
- On headless Linux hosts running lingering `systemd --user` units without an unlocked desktop session, desktop keyrings (such as Linux Secret Service) or an interactive `ssh-agent` may be unavailable; in that case, configure `GH_TOKEN` and env-based agent credentials (`GEMINI_API_KEY` with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`, or `AGY_ADC_AUTH=true` after `gcloud auth application-default login` for `antigravity`).
- On the `container` backend (for HTTPS pushes or `[release]` passes) or when using a dedicated GitHub bot account, set `GH_TOKEN`.

Values never appear in CLI output: `secrets-setup` prints key names only, and run logs redact known secret values.

## Keeping config and prompts out of the repo (greenroom)

`ghostrail.toml` and `prompts/` normally live in the repository they configure, which can leak factory internals or private tracker names in a public repository. `--greenroom` scaffolds them into a directory outside the repo instead:

```bash
ghostrail init code --greenroom                       # a per-repo directory you manage
ghostrail init code --greenroom ~/my-greenroom-repo   # or a directory of your choosing
```

This writes a small pointer file, `.ghostrail-config`, at the repo root, and `run`, `watch`, `respond`, `triage`, `learn`, `release`, and `start` follow it automatically with no `--config` flag needed. Keep `.ghostrail-config` out of version control; it is host-specific, like `.ghostrail.env`. Running `ghostrail init code --greenroom` on a repo already set up in place migrates its `ghostrail.toml` and `prompts/` into the greenroom directory and removes the in-repo copies.

### Pairing with Greenroom

The name comes from [Greenroom](https://github.com/jesserobbins/greenroom) by Jesse Robbins, which places a public repo and a private sibling repo under one parent folder:

```text
~/src/myproject/
├── myproject-public/     # the repo ghostrail runs in
└── myproject-private/    # the green room
```

Point `--greenroom` at a subdirectory inside the private repo so your factory config and prompts live in private version control:

```bash
cd ~/src/myproject/myproject-public
ghostrail init code --greenroom ../myproject-private/ghostrail
```

`init` writes an absolute path into `.ghostrail-config`. To share the same layout across machines, change it to a repo-relative path (`../myproject-private/ghostrail`), which resolves relative to the repo root.

## Global artifacts

Shared references (writing guidelines, formats, strategy) live once in `~/.config/ghostrail/artifacts/` and are staged into every run that lists them in top-level `artifacts` in `ghostrail.toml`. List available global artifacts with `ghostrail artifacts`.

## Learning from merged human edits

`ghostrail learn` turns human edits merged onto your base branch and non-bot PR or tracker review comments into proposed updates against your prompts, rules, or documentation. It runs in its own isolated workspace and never modifies instructions mid-run.

1. Add a `[learn]` table to `ghostrail.toml` naming your learn prompt and the exact files or globs the pass may modify (`ghostrail init content` scaffolds a starter `prompts/learn.md` and a commented `[learn]` block):

```toml
[learn]
prompt = "prompts/learn.md"
targets = ["prompts/*.md", "AGENTS.md", "docs/**"]
include_paths = ["articles/**", "research/**"]   # optional allowlist of source files
every = "30m"                                    # or "off" for manual runs only
```

2. Keep `prompts/learn.md` reading `.ghostrail/learn-context.md` (which Ghostrail stages with the eligible human diff, review comments, and allowed `targets`) and writing a bulleted summary to `.ghostrail/learn-notes.md` alongside `.ghostrail/result.json`.
3. Preview discovered candidates and idempotency keys without invoking the agent or opening pull requests:

```bash
ghostrail learn --dry-run
```

4. Run a single candidate by identifier or path substring, or run a full pass:

```bash
ghostrail learn --once your_item_or_path
ghostrail learn
```

5. Review and merge the resulting pull request on `learn/<identifier>` (configurable via `[learn].branch_prefix`).

Ghostrail enforces three safety boundaries on every learn pass:

- **Target confinement:** Staged edits outside `[learn].targets` fail closed before push, and files matching `targets` are excluded from source-diff scanning so learn commits do not feed back into themselves.
- **GitHub-backed idempotency:** Learn PRs carry the `ghostrail-learn` label (so `respond` does not loop on them) and embed an `Inputs-SHA` marker (`<!-- ghostrail-learn-inputs-sha: ... -->`). Identical inputs are skipped; newer merged edits for the same item refresh the existing open learn PR with `--force-with-lease` instead of opening duplicates.
- **Privileged-change sign-off:** Learn PRs never auto-merge. If `[learn].targets` permits editing `ghostrail.toml` or `.github/workflows/**`, any change to privileged config tables (`[gate]`, `[guardrails]`, `[backend]`, `[output]`), privileged `[agent]` keys (`kind`, `allowed_tools`, `disallowed_tools`, `binary`, `extra_args`), privileged `[learn]` keys (`targets`, `run_gate`, `include_paths`, `exclude_paths`, `prompt`), or CI workflows adds a warning banner to the PR body and lists the flagged paths in `privilegedChanges` in the JSON output.

See the [`[learn]` configuration reference](config.md#learn-optional) for all keys and defaults.

## Scheduling with cron or containers (without systemd)

`ghostrail start` installs a `systemd --user` service that runs `ghostrail watch`. On hosts or containers without systemd (cron, launchd, Kubernetes CronJobs, or `docker exec`), schedule one-shot commands instead:

```cron
*/5 * * * *  ghostrail run -C /srv/repos/my-factory
*/5 * * * *  ghostrail respond -C /srv/repos/my-factory
*/30 * * * * ghostrail learn -C /srv/repos/my-factory
0 3 * * *    ghostrail maintain -C /srv/repos/my-factory
```

All four commands share the repo's global `FileLock` (`<state-dir>/lock`), so overlapping schedules skip cleanly without racing. `ghostrail run` also prunes merged branches and runs throttled `[retention]` store pruning opportunistically at the end of a tick. Schedule `ghostrail maintain` (use `--dry-run` or `--json` to inspect) when you want deterministic daily or hourly cleanup of merged branches and old run rows, events, and artifacts even on idle queues.

## Uninstalling Ghostrail

`ghostrail uninstall` is the machine-level inverse of `ghostrail install`. On a terminal it inspects what is installed and shows a multiselect checklist with safe defaults pre-selected and optional user data unselected:

- **Selected by default:** background systemd user units (`services`), the global `/ghostrail` agent skill (`skill`), and the global npm package (`cli`).
- **Unselected by default:** the factory container image (`image`, default `ghostrail-factory:local`), the global config and secrets directory (`config`, `~/.config/ghostrail`), and the global run state directory (`state`, `~/.local/state/ghostrail`).

```bash
ghostrail uninstall                 # interactive multiselect on a TTY
ghostrail uninstall --dry-run       # preview without modifying anything
ghostrail uninstall --yes           # non-interactive safe default (services, skill, CLI)
ghostrail uninstall --purge --yes   # remove everything including image, config, and state
```

Individual flags (`--services`/`--no-services`, `--skill`/`--no-skill`, `--cli`/`--no-cli`, `--image`/`--no-image`, `--config`/`--no-config`, `--state`/`--no-state`, `--data`/`--no-data`, `-t`/`--tag`) override defaults, with negative flags always winning. Hand-edited systemd units are stopped without deleting their files, foreign skills are never touched, and per-repo files (`ghostrail.toml`, `prompts/`, `.ghostrail.env`, `.ghostrail-config`) are left untouched and listed at the end.

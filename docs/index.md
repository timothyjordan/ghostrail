# Ghostrail

Keep your coding agent but put it on rails. One config file turns any repo into a guardrail-bound software factory: isolated runs, CI-mirrored gates, hard spend caps, and a human merge gate.

Drop in `ghostrail.toml` and a prompt file. Ghostrail pulls eligible work from your tracker, isolates each item, runs a sandboxed headless coding agent that only writes files, gates the change against a mirror of your CI, and opens a pull request. It never merges automatically.

## Quickstart

Install the CLI and `/ghostrail` agent skill, scaffold your repository, verify your setup, and run your first tick:

```bash
npx ghostrail install         # CLI + skill, then offers credential setup
ghostrail init code           # or: ghostrail init content
ghostrail doctor              # probe config, credentials, agent, and tracker
ghostrail run                 # one tick: claim, isolate, run, gate, open PRs
ghostrail dashboard           # inspect runs at http://127.0.0.1:5051/
```

`ghostrail init` records what it scaffolded in `ghostrail.template.json`. Commit that file so `ghostrail init code --diff` and `--update` can tell your local edits apart from upstream template updates.

## How a factory runs

Each tick acquires a single global lock, discovers eligible items from your tracker, and processes a bounded batch up to `[guardrails].max_items_per_run`. For each item, Ghostrail claims it, provisions an isolated workspace, runs the agent, executes `[gate].commands`, and routes the outcome to a pull request (`done`), back to a human with questions (`blocked` or `noop`), or a reset (`failed`). Repeated failures retry on an exponential backoff and hand back to a human once they hit `[guardrails].max_failures` (or `max_transient_failures` for provisioning errors and timeouts).

Five stages cover the full lifecycle:

- **`ghostrail run` / `watch` / `start`:** `run` executes one tick and exits (for cron). `watch --interval 5m` loops in the foreground, running the fix queue plus `respond` (`[respond].every`, default `5m`), `triage` (`[triage].every`, default `30m`), and `learn` (`[learn].every`, default `30m`) one pass at a time under the global lock. `start` installs user services that run `watch` and the cross-ghostrail dashboard.
- **`ghostrail respond`:** Folds new human comments from the pull request and its tracker issue back into the branch, ignoring its own hidden-marker comments and bot logins on `[respond].ignore_authors`. A human comment containing `"resolve conflicts and merge"` is the sole per-PR exception to the human merge gate, pipelined one PR at a time so two merges never race the base branch.
- **`ghostrail triage`:** Decomposes large issues into ordered sub-issues with dependency links (configured under `[triage]`).
- **`ghostrail learn`:** Scans merged base-branch history for eligible human edits after an AI baseline commit, gathers filtered human review comments, and opens or updates a PR modifying only `[learn].targets`, idempotent by GitHub-backed content hash and gated by `[gate]`.
- **`ghostrail release`:** Runs `[release].prompt` directly on the base branch on demand only, triggered from the CLI or the dashboard's **release** button (never on a schedule).

### Recurring issues

Tag an issue's title or description with `#daily`, `#weekly`, `#monthly`, or `#every-3d` (any `#every-<n><h|d|w>`) to re-run it on a cadence even if an earlier cycle's pull request stays open. On trackers that support sub-issues (Linear and GitHub Issues), Ghostrail keeps the recurring issue as a standing parent schedule item and spawns an idempotent child sub-issue per due cycle (stripping the recurrence hashtag, forwarding the parent's description and comment thread to the agent, and opening the branch and pull request against the child). Tracker PR automations (`Todo -> In Progress -> Done` or `Closes #`) and `ghostrail respond` track the cycle child through merge while Ghostrail posts the next-eligible timestamp on the parent and returns the parent to the queue. Trackers without sub-issue support fall back to single-issue cycle-tagged branches. No extra config is required.

## The four seams

Ghostrail extracts factory orchestration behind four config tables in `ghostrail.toml`:

- **Source (`[source]`):** Where work comes from. `linear` and `github-issues` ship today; `beads` is planned.
- **Agent (`[agent]`):** The headless coding agent inner loop. `claude-code`, `codex`, `antigravity`, and `muse` ship today.
- **Backend (`[backend]`):** Workspace isolation across five verbs (`provision`, `exec`, `stream`, `result`, `teardown`). `local-worktree` and `container` ship today; `firecracker`, `e2b`, and `remote` are planned.
- **Gate (`[gate]`):** Your CI commands, run in order inside the isolated workspace before any pull request opens.

## Driving it from your coding agent

`ghostrail skill` installs a `/ghostrail` skill into the coding agents you have configured (Claude Code, Cursor, Codex, and others, detected automatically) so you can manage the factory from inside your agent:

- `/ghostrail customize`: Reads the repo stack, CI workflow, and test conventions, then proposes concrete edits to the scaffolded prompts and `[gate].commands`.
- `/ghostrail doctor`: Runs `ghostrail doctor` to probe the live agent, tracker, gate, and container image (`--quick` skips slow or paid probes; `--json` outputs machine-readable results).
- `/ghostrail init`, `update`, `status`, `run`, `respond`, `triage`, `learn`, `release`.

The installer is idempotent: `--project` commits the skill into a repo, `--check` reports staleness, and `ghostrail skill uninstall` removes only Ghostrail's own files. `ghostrail self-update` upgrades both the CLI and the skill together, and `ghostrail uninstall` removes background services, the global skill, and the global CLI (with optional removal of the factory image, `~/.config/ghostrail`, and `~/.local/state/ghostrail`).

## Where to go next

| Guide | What it covers |
| --- | --- |
| [Setup guide](setup.md) | Repo setup, layered config and fork overrides, credentials, greenroom, global artifacts, `ghostrail learn`, and ephemeral container runs |
| [Configuration reference](config.md) | Every `ghostrail.toml` table, key, type, default, and shipped connector capability |
| [How a tick works](ticks.md) | Exact tick sequence, global lock, guardrail interactions, failure backoff, and store retention |
| [Choosing a backend](backends.md) | `local-worktree` vs. `container` isolation, environment forwarding, and building the factory image |
| [Board and dashboard](board.md) | Live run detail, PR CI state, review mode, pausing, release button, and remote access |
| [Factory research log](factory-research.md) | Weekly software factory research baseline, refresh cadence, and recommendations mapped to Ghostrail defaults |
| [Telemetry and privacy](privacy.md) | Anonymous usage metrics, opt-out controls, and allowlisted events |

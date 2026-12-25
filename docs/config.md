# Configuration reference

`ghostrail.toml` defines the whole factory: one file, one table per adapter seam. Every key below is read and validated in [`src/config/load.ts`](../src/config/load.ts), with defaults from [`src/config/schema.ts`](../src/config/schema.ts).

## Layer precedence and validation

Ghostrail merges configuration from four layers, lowest to highest precedence:

```text
built-in defaults < ~/.config/ghostrail/settings.toml < ghostrail.toml < ~/.config/ghostrail/repos/<repo-key>/config.toml
```

Run `ghostrail config --effective` (or `--json`) to inspect the merged values and see which layer supplied each key. See the [setup guide](setup.md#layered-configuration-and-fork-overrides) for per-repo deployment overrides on forks.

Four rules apply across every table:

- **Most-restrictive telemetry opt-out:** Setting `[telemetry].enabled = false` in any layer wins and cannot be re-enabled by another layer.
- **Durations are strings:** Keys such as `timeout`, `claim_ttl`, `every`, `settle_window`, `retry_backoff`, and `retry_backoff_cap` require a whole positive number plus `s`, `m`, or `h` (`"90s"`, `"30m"`, `"2h"`). Day units (`"7d"`, `"30d"`) are accepted only by `[retention]` windows and `[output].retain_merged_branches`. A bare number (`30`) is a validation error.
- **Independent key validation:** Every key is checked independently so one typo does not hide errors elsewhere. If any error is recorded, `ghostrail run` and `ghostrail watch` refuse to start and print `config error at <path>: ...` lines to `stderr`.
- **Optional tables use defaults:** `[backend]`, `[gate]`, `[guardrails]`, and `[output]` can be omitted entirely.

## Top-level keys

Place top-level keys before the first `[table]` header in `ghostrail.toml`. In TOML, any key written below a table header belongs to that table instead of the document root.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `artifacts` | array of strings | single-segment names of shared files under `~/.config/ghostrail/artifacts/` | `[]` | no |

## `[factory]`

`[factory]` identifies the factory, sets the target base branch, and optionally points at a remote clone URL for ephemeral runs.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `name` | string | any non-empty string | none | yes |
| `base_branch` | string | any non-empty string not starting with `-` | `"main"` | no |
| `source` | string | git URL or local path not starting with `-` | none (uses `--repo` in place) | no |

## `[source]`

`[source]` selects the issue tracker and scopes which team, project, or repository the factory queries.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `kind` | string | `"linear"` \| `"github-issues"` \| `"beads"` (`beads` is planned) | `"linear"`* | yes |
| `team` | string | Linear team key (for example `"TJ"`) | `""` | yes for `linear`, no otherwise |
| `project` | string | Linear project name within the team | none | no |
| `repo` | string | `owner/repo` slug for `github-issues` when issues live in another repo | origin remote slug | no |
| `in_progress_state` | string | Linear workflow state name set when claiming an item (`kind = "linear"` only; ignored by `github-issues`; shared with triage) | `"In Progress"` | no |
| `reset_state` | string | Linear workflow state name set when resetting a failed fix-loop item (`kind = "linear"` only; ignored by `github-issues`; triage always resets to `triage.eligible.state`) | `eligible.state`, else `"Todo"` | no |
| `in_progress_label` | string | GitHub label added on claim, excluded during eligible-issue discovery (`listEligible`), and removed on reset, handback, or triage decompose (`kind = "github-issues"` only; ignored by `linear`). Set this when `eligible.assignee` is `"me"` or omitted so claimed items do not starve unstarted work. | none | no |
| `human_assignee` | string | GitHub login assigned when handing a blocked or out-of-scope item back to a human (`kind = "github-issues"` only; falls back to `[review].notify_assignee`, prior assignee, or issue author). In a single-account setup under `assignee = "unassigned"`, handback keeps the viewer assigned, removes `in_progress_label`, and preserves queue labels; on label-only queues (or unowned issues), it strips eligible queue labels so the item leaves the queue. | none | no |

\* A missing or invalid `kind` records a validation error and falls back to `"linear"` while the rest of the file continues validating.

### `[source.eligible]`

`[source.eligible]` filters which tracker items qualify for work. All set filters combine with logical AND. `[triage.eligible]` uses the exact same shape.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `state` | string | tracker workflow state name | none (not filtered) | no |
| `label` | string or array of strings | one or more label names (AND'd) | `[]` (not filtered) | no |
| `exclude_labels` | string or array of strings | one or more label names to exclude (case-insensitive) | `[]` (not filtered) | no |
| `assignee` | string | `"unassigned"` \| `"me"` \| user email or ID | none (not filtered) | no |

Note: on Linear, when an item exhausts its failure allowance and gives up, Ghostrail claims it (moving it to `in_progress_state`) and reassigns it to a human without removing labels; pure label-only filters without `state` or `assignee` will therefore still match the item on later ticks. Include `state` or `assignee` in `eligible` if you want give-up to take an item out of the eligible pool automatically. On GitHub Issues, set `assignee = "unassigned"` when using epics or single-account setups (so handed-back issues and epic sub-issues stay out of the queue while preserving `blocked_by` scope), and set `in_progress_label` if using `assignee = "me"` or omitting `assignee`.

## `[agent]`

`[agent]` selects the headless coding agent connector, prompt file, tool allowlist/denylist, and optional binary or model overrides.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `kind` | string | `"claude-code"` \| `"codex"` \| `"antigravity"` \| `"muse"` | `"claude-code"`* | yes |
| `prompt` | string | relative path to prompt file (no `..` segments) | none | yes |
| `retry_prompt` | string | relative path to prompt file used on retries after a prior failure | none | no |
| `allowed_tools` | array of strings | tool names forwarded to connectors that support allowlists | `["Read", "Edit", "Write", "Bash", "Grep", "Glob"]` | no |
| `disallowed_tools` | array of strings | tool names forwarded to connectors that support denylists (allowed in repo-committed configs) | `[]` | no |
| `model` | string | model identifier forwarded to the connector | connector default | no |
| `binary` | string | CLI binary name or absolute path (operator layers only) | connector default | no |
| `extra_args` | array of strings | extra CLI flags appended verbatim (operator layers only) | none | no |

\* A missing or invalid `kind` records a validation error and falls back to `"claude-code"` while validation finishes.

For security, Ghostrail strips `agent.binary`, `agent.extra_args`, `backend.forward_env`, and `backend.mounts` from repository-committed `ghostrail.toml` files so untrusted repositories cannot override host executables, inject flags, forward host environment variables, or mount host files. Set those keys in `~/.config/ghostrail/settings.toml`, a per-repo deployment override (`~/.config/ghostrail/repos/<repo-key>/config.toml`), or an external greenroom config. `agent.disallowed_tools` is allowed in repository-committed configs because a denylist only restricts capability; when configured on a connector that does not support it, Ghostrail logs a one-time warning.

### Shipped agent connectors

Each connector runs headless inside the isolated workspace and forwards its own authentication environment variables into container runs:

| `kind` | Default binary | Auth env vars | Per-item USD cap | `allowed_tools` | `disallowed_tools` | `model` |
| --- | --- | --- | --- | --- | --- | --- |
| `claude-code` | `claude` | `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` | yes | yes | yes | yes |
| `codex` | `codex` | `OPENAI_API_KEY` | no | no | no | yes |
| `antigravity` | `agy` | `GEMINI_API_KEY`, `AGY_ADC_AUTH` (optional when signed in with `agy`) | no | no | no | yes |
| `muse` | `muse` | `MUSE_API_KEY` | no | no | no | yes |

## `[backend]`

`[backend]` controls where each run executes. See [choosing a backend](backends.md) for isolation trade-offs, container env forwarding rules, and read-only host mounts.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `kind` | string | `"local-worktree"` \| `"container"` \| `"firecracker"` \| `"e2b"` \| `"remote"` | `"local-worktree"` | no |
| `image` | string | container image reference (for example `"ghostrail-factory:local"`) | none | needed for `container` |
| `managed_checkout` | boolean | `true` \| `false` | `true` | no |
| `forward_env` | array of strings | host env var names (never values) to forward into container agent and gate runs (operator layers only) | `[]` | no |
| `mounts` | array of strings or tables | `"<host>:<container>[:ro\|:rw]"` or `{ host, container, readonly = true }` bind mounts for container runs (operator layers only) | `[]` | no |

`managed_checkout` applies only to `local-worktree`: `true` creates worktrees from a bare clone under Ghostrail's state directory, while `false` borrows your working checkout directly. `forward_env` and `mounts` apply to `container` runs and are stripped from repo-committed `ghostrail.toml` files (with a warning in `ghostrail config --effective`). Mounts default to `readonly = true` and reject unsafe container targets such as `/`, `/work`, `/workspace`, `/ghostrail-profile`, `/tmp`, `/proc`, `/sys`, `/dev`, or any path containing `..`. Forwarded env var values are passed to `docker exec` by name (`-e KEY`) via the child process environment (never inline in `docker` argv) and are automatically added to secret redaction. `firecracker`, `e2b`, and `remote` are reserved in the schema and fail with a clear error until implemented.

## `[gate]`

`[gate]` runs shell commands in order inside the workspace to verify the agent's changes before Ghostrail opens a pull request.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `commands` | array of strings | shell commands run in order inside the workspace | `[]` | no |

## `[guardrails]`

`[guardrails]` bounds batch size, spend, runtime, concurrency, and failure retries. See [how a tick works](ticks.md) for how these levers interact.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `max_items_per_run` | number | `> 0` | `3` | no |
| `budget_usd_per_item` | number or string | `> 0`, or `"unlimited"` | `3` | no |
| `max_cost_usd_per_run` | number or string | `> 0`, or `"unlimited"` | `5` | no |
| `timeout` | duration string | e.g. `"30m"` | `"30m"` | no |
| `claim_ttl` | duration string | e.g. `"2h"` | `"2h"` | no |
| `concurrency` | number | `> 0` | `1` | no |
| `max_failures` | number | `> 0` | `3` | no |
| `max_transient_failures` | number | `> 0` | `5` | no |
| `retry_backoff` | duration string | e.g. `"10m"` | `"10m"` | no |
| `retry_backoff_cap` | duration string | e.g. `"4h"` | `"4h"` | no |

`budget_usd_per_item` acts as both the per-item ceiling and the assumed charge when an agent run reports no cost. Setting either budget key to `"unlimited"` disables that cap; when `budget_usd_per_item = "unlimited"`, an unmeasured run is charged `$0` instead of a per-item ceiling.

## `[output]`

`[output]` controls pull request creation, branch naming, conventional commit types, staged path guardrails, and post-merge branch cleanup.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `open_pr` | boolean | `true` \| `false` | `true` | no |
| `draft` | boolean | `true` \| `false` | `false` | no |
| `open_as_draft_then_ready` | boolean | `true` \| `false` (cannot be combined with `draft = true`) | `false` | no |
| `auto_merge` | boolean | `true` \| `false` | `false` | no |
| `branch_prefix` | string | any non-empty string | `"ghostrail"` | no |
| `commit_type` | string | conventional-commit type (e.g. `"feat"`, `"fix"`, `"chore"`) | `"chore"` | no |
| `signoff` | boolean | `true` \| `false` (passes `-s` / `--signoff` for DCO-enforced repos) | `false` | no |
| `retain_merged_branches` | duration string | non-negative duration (`s`, `m`, `h`, `d`; e.g. `"0h"`, `"24h"`, `"7d"`) | none (prune immediately) | no |
| `allowed_paths` | array of strings | repo-root-anchored glob patterns; when non-empty, every touched path must match at least one pattern | `[]` (no allowlist) | no |
| `forbidden_paths` | array of strings | repo-root-anchored glob patterns; no touched path may match any pattern | `[]` (no denylist) | no |

`auto_merge` hard-defaults to `false` because a human owns every merge. Setting `open_as_draft_then_ready = true` opens the PR as a draft and immediately calls `gh pr ready` so automations listening for the draft-to-ready event (such as Linear status transitions) fire without leaving the PR in draft state.

Setting `signoff = true` passes `-s` to every Ghostrail `git commit` (`run`, `respond`, conflict resolution, and `learn`) and `--signoff` to clean `git merge` commits so git appends a `Signed-off-by: Name <email>` trailer using the workspace's configured git identity. Enable this on repositories that enforce Developer Certificate of Origin (DCO) sign-off in CI.

`allowed_paths` and `forbidden_paths` are enforced before committing and pushing in `ghostrail run` and `ghostrail respond` (including conflict resolution), checking both staged changes and commits made during the run; offending paths fail cleanly without pushing. Patterns match against the full repo-relative path from the repo root (a leading `/` is normalized to the root): `*` and `?` do not match `/`, `**/` matches any directory depth including zero directories, and a plain path with no glob characters (`.github`) or a trailing `/` (`.github/`) matches that entire directory tree. To block matching filenames at any depth, prefix them with `**/` (for example, `forbidden_paths = ["**/*.pem", "**/*.env", ".github/"]`).

Local branches under `branch_prefix` are pruned automatically once their PR merges (after each `ghostrail run` tick, after non-idle ticks or every 15 minutes during `ghostrail watch`, or via `ghostrail maintain`). Run `ghostrail prune` (with `--dry-run`, `--include-closed`, or `--json`) or `ghostrail maintain` to preview or run cleanup manually.

## `[review]` (optional)

`[review]` enables the green-gate pull request loop: Ghostrail waits for CI and any listed automated reviewers to pass, attempts automatic fixes on failures up to `max_fix_attempts`, and only then marks the PR ready and alerts a human.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `wait_for_ci` | boolean | `true` \| `false` | `true` | no |
| `reviewers` | array of strings | check names or GitHub bot logins (e.g. `["roborev"]`) | `[]` | no |
| `max_fix_attempts` | integer | `>= 1` | `3` | no |
| `open_as_draft_until_green` | boolean | `true` \| `false` | `true` | no |
| `notify_assignee` | string | GitHub username requested for review once green or escalated | none | no |
| `settle_window` | duration string | wait window after push before concluding no checks will appear | `"60s"` | no |

## `[respond]` (optional)

`[respond]` enables `ghostrail respond`, folding new human PR comments (both top-level conversation comments and line-level inline diff review comments) and tracker comments back into existing factory branches. Omit the section to leave it disabled.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `prompt` | string | relative path to prompt file | none | yes, if `[respond]` is present |
| `ignore_authors` | array of strings | comment authors respond never acts on | `[]` | no |
| `allowed_authors` | array of strings | GitHub logins always trusted to trigger respond and merge commands | `[]` | no |
| `allowed_associations` | array of strings | GitHub `authorAssociation` values trusted to trigger respond and merge commands | `["OWNER", "MEMBER", "COLLABORATOR"]` | no |
| `every` | string | duration, or `"off"` | `"5m"` | no |
| `ack` | boolean | `true` \| `false` | `false` | no |

Respond skips comments carrying Ghostrail's hidden marker, comments from ignored authors, and GitHub comments whose author is neither in `allowed_authors` nor holds an association in `allowed_associations`. Inline review comments include their file path, line number, and diff hunk in `.ghostrail/feedback.md`, and replies to inline review comments are posted in-thread with `<!-- ghostrail -->`. When `ack = true`, after a successful revision push, Ghostrail adds a `:rocket:` reaction to handled GitHub comments (conversation and inline) and resolves handled top-level Linear comment threads while keeping the local watermark store intact. The effective ignore list is the case-insensitive union of built-in source defaults (`linear` for a Linear source), `ignore_authors`, and the comma-separated `GHOSTRAIL_SELF_LOGINS` environment variable.

## `[triage]` (optional)

`[triage]` enables `ghostrail triage`, which decomposes large issues into ordered sub-issues.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `prompt` | string | relative path to prompt file | none | yes, if `[triage]` is present |
| `eligible` | inline table | same shape as [`[source.eligible]`](#sourceeligible) | `{ labels: [] }` | no |
| `every` | string | duration, or `"off"` | `"30m"` | no |

`every` controls how often `ghostrail watch` runs `respond`, `triage`, or `learn` alongside the fix queue, one pass at a time under the global lock. Set `every = "off"` to leave a pass out of `watch` while keeping the manual command usable.

## `[learn]` (optional)

`[learn]` enables `ghostrail learn`, which scans merged base-branch history for eligible human edits after an AI baseline commit, gathers filtered human review comments, and opens or updates a PR modifying only `targets`. It runs in its own isolated pass and never modifies instructions mid-run. Learn PRs open on `<branch_prefix>/<identifier>` branches, carry the `ghostrail-learn` label, embed a GitHub-backed content hash for idempotency, pass `[gate]` when `run_gate = true`, and never auto-merge. If `targets` permits editing `ghostrail.toml` or `.github/workflows/**`, changes to privileged config tables (`[gate]`, `[guardrails]`, `[backend]`, `[output]`), privileged `[agent]` keys (`kind`, `allowed_tools`, `disallowed_tools`, `binary`, `extra_args`), privileged `[learn]` keys (`targets`, `run_gate`, `include_paths`, `exclude_paths`, `prompt`), or CI workflows add a warning banner to the PR body and list the flagged paths in `privilegedChanges` for explicit human sign-off.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `prompt` | string | relative path to learn prompt file | none | yes, if `[learn]` is present |
| `targets` | string[] | repo-relative paths or glob patterns the learn pass may edit | none | yes, non-empty if `[learn]` is present |
| `include_paths` | string[] | optional glob allowlist of repo files scanned as learning sources | all non-excluded files | no |
| `exclude_paths` | string[] | optional glob denylist of repo files skipped as learning sources | none (`targets` are always excluded) | no |
| `lookback_days` | integer | positive integer days of merged base-branch history to scan | `90` | no |
| `every` | string | duration, or `"off"` | `"30m"` | no |
| `branch_prefix` | string | safe git branch prefix for learn PRs (`<prefix>/<id>`) | `"learn"` | no |
| `max_items_per_run` | integer | positive integer cap on candidates processed per tick | `5` | no |
| `run_gate` | boolean | run `[gate].commands` before opening a learn PR | `true` | no |

## `[release]` (optional)

`[release]` enables `ghostrail release` and adds a **release** button on the dashboard. Unlike `respond`, `triage`, and `learn`, `[release]` has no `every` key and never runs on a schedule.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `prompt` | string | relative path to release prompt file | none | yes, if `[release]` is present |

## `[retention]` (optional)

`[retention]` controls automatic pruning of the local run store during `ghostrail watch`, `ghostrail maintain`, and opportunistically (throttled) at the end of `ghostrail run`.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `enabled` | boolean | `true` \| `false` | `true` | no |
| `runs` | string | positive duration (e.g. `"90d"`), `"off"`, or `"unlimited"` | `"30d"` | no |
| `events` | string | positive duration, `"off"`, or `"unlimited"` | `"30d"` | no |
| `artifacts` | string | positive duration, `"off"`, or `"unlimited"` | `"30d"` | no |
| `max_artifact_bytes` | integer or string | positive integer, `0`, `"off"`, or `"unlimited"` | `268435456` (256 MiB) | no |

## `[telemetry]` (optional)

`[telemetry]` lets a repository disable anonymous CLI usage telemetry. See [telemetry and privacy](privacy.md) for all opt-out controls.

| Key | Type | Values | Default | Required |
| --- | --- | --- | --- | --- |
| `enabled` | boolean | `true` \| `false` | `true` | no |

## Complete working example

This core `ghostrail.toml` configures a code factory with top-level `artifacts`, a Linear queue, `claude-code`, and CI gate commands:

```toml
artifacts = ["style-guide"]     # top-level keys must come before any [table] header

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

Add optional stage and policy tables below `[output]` as needed:

```toml
[guardrails]
max_items_per_run = 3
budget_usd_per_item = 3
max_cost_usd_per_run = 5
timeout = "30m"
claim_ttl = "2h"
concurrency = 1

[review]
wait_for_ci = true
reviewers = []
max_fix_attempts = 3
open_as_draft_until_green = true

[respond]
prompt = "prompts/respond.md"
ignore_authors = ["linear"]
every = "5m"

[triage]
prompt = "prompts/triage.md"
eligible = { state = "Todo", label = "triage", assignee = "unassigned" }
every = "30m"

[learn]
prompt = "prompts/learn.md"
targets = ["prompts/*.md", "AGENTS.md"]
every = "30m"
```

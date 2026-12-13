# Spec: `ghostrail learn` self-improvement stage (TJ-1403, TJ-1404, TJ-1405)

Source of intent: TJ-1403, TJ-1404, TJ-1405 (Epic TJ-1369, Phase 4 MVP). Written before the implementation.

## Problem

Ghostrail resolves issues (`run`), folds in review feedback (`respond`), decomposes work (`triage`), and cuts releases (`release`), but it has no loop that learns from human edits and review comments after work merges. Today that loop exists only as a custom bash script (`scripts/improve.sh`) inside `timothyjordan/research`, which blocks moving `timothyjordan/research` and `timothyjordan/tjwrite` onto Ghostrail and leaves every other factory without self-improvement.

## Scope (MVP)

This spec covers inward, local self-improvement (`TJ-1403`, `TJ-1404`, `TJ-1405`):

- A `[learn]` config block and `ghostrail learn` CLI pass, scheduled inside `ghostrail watch`.
- Diffing the pure-AI baseline commit against eligible human edits on the merged base branch, plus filtered human review comments from the tracker and PR.
- Opening or updating an inward local PR that edits only configured `targets`, gated by `[gate]` when present, and idempotent by GitHub-backed content hash.
- Never self-editing mid-run (pinned config, isolated workspace, never editing `base_branch` directly) and flagging PRs that touch privileged config or CI blocks.

Out of scope for MVP:

- Outward upstream contributions (`ghostrail contribute`, TJ-1406).
- Run-store aggregate metrics as learning inputs (TJ-1407, which depends on Phase 3 TJ-1401).

## Behavior

### 1. Config: optional `[learn]` section (`src/config/schema.ts`, `src/config/load.ts`)

`GhostrailConfig` gains an optional `learn?: LearnConfig`. Absent by default: a config without `[learn]` behaves identically to today.

When `[learn]` is present, it must be a TOML table with the following keys:

- `prompt` (required string): relative path to the learn prompt file, validated with `isSafeRelativePromptPath` (same as `[respond].prompt` and `[triage].prompt`).
- `targets` (required non-empty string array): repo-relative file paths or glob patterns the learn agent is allowed to edit (for example `["reference/research-rules.md", "project-instructions.md"]` or `["prompts/**", "ghostrail.toml"]`). Every entry is validated with the same path-pattern validator as `[output].allowed_paths`.
- `include_paths` (optional string array): glob allowlist of repo files to scan as learning sources (for example `["**/*.md"]`). When omitted or empty, all non-excluded files changed within `lookback_days` are eligible candidates.
- `exclude_paths` (optional string array): glob denylist of repo files never treated as learning sources (for example `["README.md", "scripts/**", "reference/**", "episodes/**"]`). Paths matching `targets` are always excluded as learning sources so the pass never learns from its own edits.
- `lookback_days` (optional positive integer, default `90`): how many days of history on `origin/<base_branch>` to inspect.
- `every` (optional duration string or `"off"`, default `"30m"`): how often `ghostrail watch` runs `learn`. Setting `"off"` removes it from `watch` while keeping manual `ghostrail learn` working.
- `branch_prefix` (optional string, default `"learn"`): branch prefix for learn PRs (`<branch_prefix>/<id>`). Validated as a safe git branch segment (non-empty, no whitespace, no `..`, no leading `-` or `/`). Setting `"improve"` allows seamless continuity with existing `improve/<id>` PRs from `research`.
- `max_items_per_run` (optional positive integer, default `5`): upper bound on candidates processed in one `learn` tick, preventing a large backlog from exhausting a single tick's budget.
- `run_gate` (optional boolean, default `true`): when `true` and `[gate].commands` is non-empty, run `[gate]` inside the workspace before committing and pushing a learn PR. Content factories with empty `[gate].commands` skip gating automatically.

### 2. Structured commit trailers on `run`, `respond`, and `learn`

To distinguish pure-AI drafts, human-driven revisions, and automated rewrites reliably without brittle subject-line guessing alone:

- `GitHubPublisher` (`src/publish/github-publisher.ts`) appends trailers to the initial commit message:
  - `Ghostrail-Pass: run`
  - `Ghostrail-Item: <item.id>`
- `respond` (`src/respond/respond.ts`) appends trailers when committing:
  - Human feedback revision: `Ghostrail-Pass: respond` and `Feedback-Source: human-comment`
  - Green-gate automated CI/review fix: `Ghostrail-Pass: respond` and `Feedback-Source: automated`
- `learn` commits with trailers:
  - `Ghostrail-Pass: learn`
  - `Ghostrail-Item: <identifier>`
  - `Inputs-SHA: <key>`

All existing commit subjects remain unchanged so existing git hooks, conventions, and tests keep working.

### 3. Baseline resolution and eligible diff extraction (`src/learn/diff.ts`)

For each candidate file `<path>` on `origin/<base_branch>` modified within `lookback_days`:

1. **Find baseline commit (`findBaselineCommit` / `findBaselinesByFile`):** find the most recent non-merge commit touching `<path>` reachable from `origin/<base_branch>` that either:
   - carries `Ghostrail-Pass: run` in its final git trailer paragraph (with no other `Ghostrail-Pass:` pass value and no multi-commit squash body), OR
   - has a subject starting with `Draft:` and no multi-commit squash body (backward compatibility with `draft-queue.sh` history in `research` and `tjwrite`).
   If no pure baseline commit exists (for example, human-authored files or multi-commit squash merges that mix AI output with human edits), skip `<path>`.

2. **Classify commits (`isEligibleHumanCommit`):** a non-merge commit on the ancestry path `(baselineSha, origin/<base_branch>]` touching `<path>` is **excluded** (returns `false`) if any of the following hold:
   - Body carries `Feedback-Source: automated` or `Automated-Review: true` (case-insensitive).
   - Body carries any `Ghostrail-Pass:` trailer other than `Ghostrail-Pass: respond` paired with `Feedback-Source: human-comment` (excluding `run`, `learn`, `release`, `triage`, and untagged `respond` commits).
   - Subject starts with `Draft:`, `Lint fix:`, `learn:`, or `respond: fix CI`, or matches the legacy `improve.sh` pattern `Improve <...> instructions from <id>` (`/^Improve .+ instructions from /`). Ordinary human subjects starting with `"Improve"` stay eligible.
   - Subject or body mentions `roborev` (case-insensitive).
   - Subject starts with `Revise report from feedback` without a `Feedback-Source: human-comment` trailer (preserving legacy untagged-feedback exclusion).
   Otherwise the commit is **eligible** (human hand-edits and `Feedback-Source: human-comment` revisions).

3. **Build eligible diff (`buildEligibleDiff`):**
   - Walk non-merge commits touching `<path>` on the ancestry path `(baselineSha, origin/<base_branch>]` with `--full-history` (so human reverts of AI edits under TREESAME merges are preserved) and find the most recent eligible commit `latestEligibleSha`. If none exists, skip `<path>`.
   - If every commit touching `<path>` in `(baselineSha, latestEligibleSha]` is eligible and equals the ancestry-path window, run a single Myers diff `baselineSha..latestEligibleSha -- <path>` (`mode: "clean"`).
   - Otherwise (an excluded commit intervened, a parallel branch merged edits to `<path>`, or sibling human branches both edited `<path>`), concatenate per-commit Myers diffs `${sha}^..${sha} -- <path>` for eligible ancestry-path commits only (`mode: "filtered"`).

### 4. Candidate grouping and identifier resolution (`src/learn/discover.ts`)

Each eligible file resolves an item `identifier`:

1. `Ghostrail-Item: <id>` trailer on `baselineSha` (first priority; works for any Linear or GitHub issue across multi-file code PRs).
2. Trailing `(<id>)` in `baselineSha`'s subject (matching `<type>: <title> (<id>)`, for example `TJ-123` or `GH-42`).
3. Issue identifier pattern `([A-Za-z]+-[0-9]+)` in the file basename (matching `2026-12-13-TJ-2318-...md`).
4. Fallback: sanitized slug derived from the file basename without extension.

Eligible files that share the same `identifier` are grouped into a single `LearnCandidate` (sorted deterministically by path), so multi-file PRs open one `<branch_prefix>/<id>` PR instead of colliding on the same branch, while single-file content reports remain 1:1.

### 5. Review comment gathering (`src/learn/comments.ts`)

For each `LearnCandidate`, gather human review comments and track whether every queried source completed:

- **Tracker comments:** if `source` is configured and `identifier` matches a valid tracker issue ID (matching `[source].team` or uppercase `[A-Z][A-Z0-9]*-[1-9]\d*` for Linear; `GH-[1-9]\d*` for GitHub Issues), call `source.listComments({ id: identifier, title: identifier })`.
- **Merged PR comments:** if `origin/<base_branch>` contains a merge commit whose second parent introduced `baselineSha` (and first parent did not) referencing a PR number (for example `Merge pull request #123`), call `host.listComments(prNumber)` and (when supported) `host.listReviewComments(prNumber)`.
- **Error handling:** definitive "not found" errors (deleted issue or PR) count as complete empty results; transient errors (network, 5xx, rate limit) mark `complete = false` so `learn` defers the candidate without hashing a partial comment list.
- **Filtering:** exclude comments containing `<!-- ghostrail -->`, `<!-- research-bot -->`, `<!-- roborev-pr-comment -->`, or `## roborev`, comments from `*[bot]` logins, and comments from authors in `resolveIgnoredAuthors(...)` (reusing `src/respond/authors.ts`).

### 6. GitHub-backed idempotency key (`src/learn/idempotency.ts`)

Compute a deterministic versioned SHA-256 key over the candidate's inputs:

- Key format: `v1:<sha256-hex>` computed from sorted file paths, baseline blobs, eligible diffs, and filtered comments.
- A candidate is **already handled** if either:
  1. `host.listPrsByBranch(branch)` returns any PR (open, closed, or merged) whose body contains `<!-- ghostrail-learn-inputs-sha: <key> -->` or `<!-- improve-inputs-sha: <key> -->`, OR
  2. `git log -1 --format=%H origin/<base_branch> --grep "Inputs-SHA: <key>"` returns a commit SHA.
- Transient failures from `listPrsByBranch` defer the candidate on real runs so local state loss never causes duplicate learn PRs (offline `--dry-run` falls back to checking git trailers with a warning).
- Already-handled candidates are skipped without provisioning a workspace or invoking the agent. If new human edits or new human comments later land for that item, the key changes and `learn` re-runs and refreshes the PR.

### 7. Never-self-edit-mid-run, target confinement, gate, and privileged-block flagging (`src/learn/learn.ts`, `src/learn/privileged.ts`)

- **Never self-edit mid-run:** configuration is loaded and pinned before execution begins. Each candidate provisions an isolated workspace via `backend.provision` branched from `origin/<base_branch>` (`mode: "create"`), never touching the operator's working tree or `base_branch` directly.
- **Staged learn context:** Ghostrail writes `.ghostrail/learn-context.md` inside the workspace with the candidate's identifier, source file list, baseline/latest labels, unified eligible diffs, filtered human comments, allowed target globs, and instructions to write a bulleted review summary to `.ghostrail/learn-notes.md` and structured status to `.ghostrail/result.json`.
- **Agent pass kind:** `"learn"` is added to `PassKind` (`src/agent/preamble.ts`), keeping the unattended no-git/no-PR preamble in force.
- **No-op handling:** if the agent returns `noop` or produces no staged diff after excluding `.ghostrail/`, tear down the workspace, emit `outcome` state `"noop"`, and do not push or open a PR.
- **Target path confinement:** before running the gate and again after a passing gate (to capture formatter/linter rewrites in the committed index), verify `HEAD` did not move, stage everything except `.ghostrail/` via `gitStageAllArgs()`, and run `assertStagedPathsAllowed` (`src/publish/path-guard.ts`) with `allowedPaths: learn.targets`. If any path lies outside `[learn].targets`, refuse to commit with a `[learn].targets` error, emit `outcome` state `"failed"`, and tear down.
- **Gate enforcement:** when `learn.runGate` is `true` and `config.gate.commands.length > 0`, run `deps.gate.run(...)` inside the workspace, emitting `gate_step` events. If any gate step exits non-zero, refuse to commit or push, emit `outcome` state `"failed"`, and tear down. After the gate passes, re-stage and re-validate the index before committing.
- **Privileged-block flagging (`TJ-1405`):** before opening or updating the PR, inspect the final staged diff against `origin/<base_branch>` (`detectPrivilegedChanges`):
  - Any modification to a `ghostrail.toml` (at repo root or any subdirectory) that adds, removes, or alters keys inside `[gate]`, `[guardrails]`, `[backend]`, or `[output]`, modifies `[agent]` execution or tool-permission keys (`kind`, `allowed_tools`, `disallowed_tools`, `binary`, `extra_args`), modifies `[learn]` confinement or gating keys (`targets`, `run_gate`, `include_paths`, `exclude_paths`, `prompt`), or causes `ghostrail.toml` to fail TOML parsing (fail-closed).
  - Any modification to CI workflow files (`.github/workflows/**`).
  - When privileged changes are detected:
    1. Prepend a GitHub `> [!WARNING]` banner to the PR body explicitly listing each flagged privileged section or file and stating that human review is required because the patch touches factory gate, guardrail, backend, output, agent tool/execution permissions, learn confinement, or CI controls.
    2. Record the list in `LearnItemResult.privilegedChanges`.
- **Publish / update PR:**
  - Before provisioning, verify whether `origin/<branch>` already exists; defer if manual reviewer commits exist on an unmerged branch or the remote cannot be verified, and allow conditional overwrite when the tip matches an already-merged PR's `headSha`.
  - Commit the validated index with `learn: improve factory instructions from <id>` and trailers `Ghostrail-Pass: learn`, `Ghostrail-Item: <id>`, `Inputs-SHA: <key>`.
  - Push to `origin <branch>` (using `--force-with-lease` against the inspected remote SHA when refreshing an existing `<branch>`, or a non-force push when creating a new `<branch>`).
  - PR body includes the privileged warning banner (if any), source metadata, `.ghostrail/learn-notes.md` summary (or `outcome.summary`), `<!-- ghostrail -->`, and `<!-- ghostrail-learn-inputs-sha: <key> -->`.
  - If an open PR already exists for `<branch>`, update its body via `host.editPrBody(pr.number, body)` and emit `pr_opened` with its number and URL. Otherwise open a new PR via `host.openPr(...)` with label `["ghostrail-learn"]` (distinct from `"ghostrail"` so `respond` does not run the code/report respond prompt against learn PRs). Never auto-merge.
- **Events & outcomes:** every processed candidate emits `claimed` (`kind: "learn"`, excluded from fix-loop retry history), `provisioned`, `agent_finished`, optional `gate_step`, optional `pr_opened`, and `outcome` (`"learned"` | `"noop"` | `"blocked"` | `"failed"`). `noop` rows with `kind: "learn"` do not require action in the review queue.

### 8. CLI, `watch`, `doctor`, and telemetry

- **`ghostrail learn`** (`src/cli.ts`, `src/cli/commands.ts`, `src/commands/help.ts`):
  - Flags: `--dry-run` (discover candidates, compute keys, print what would run; zero writes, zero agent calls, zero PRs), `--once <filter>` (filter candidates by identifier or source path substring), `-C`/`--repo`, `-c`/`--config`.
  - If `[learn]` is absent, print `"no [learn] section in the config; add one to use \`ghostrail learn\`\n"` to stderr and exit 1.
  - Acquires the repo lock (skips cleanly if locked).
  - Prints redacted `LearnTickResult` JSON to stdout; exits 1 if any processed candidate failed, 0 otherwise.
- **`ghostrail watch`** (`src/loop/schedule.ts`, `src/cli/commands.ts`):
  - `PASS_ORDER` becomes `["fix", "respond", "triage", "learn", "release"]`.
  - `duePasses` schedules `"learn"` according to `[learn].every` (default `30m`, omitted when `"off"` or `[learn]` absent).
  - Runs sequentially under the repo lock, honors `PAUSED`, isolates thrown errors, and stamps `lastRunAt.learn` on completion or error.
- **`ghostrail doctor` & telemetry** (`src/doctor/`, `src/telemetry/schema.ts`):
  - When `[learn]` is configured, `doctor` checks that `[learn].prompt` exists and is readable (`prompt:learn.prompt`).
  - Add `"learn"` to `ALLOWED_COMMANDS` and `"prompt:learn.prompt"` to `ALLOWED_CHECK_IDS`.

## Unaffected

- Configs without `[learn]` see zero behavior change in `run`, `respond`, `triage`, `release`, `watch`, or `doctor`.
- Existing `ghostrail` PRs and `respond` flows are unaffected by `learn` PRs (separate `ghostrail-learn` label and separate branch prefix).
- Auto-merge remains strictly off for all learn PRs.

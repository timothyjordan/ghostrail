# Software factory research log

This log tracks how unattended coding agent factories should run and maps those findings to Ghostrail's opinionated defaults, code modules, and documentation. Each weekly pass checks Ghostrail's shipped architecture against current coding agent CLIs, isolation backends, CI verification patterns, automated PR review loops, and `AGENTS.md` harness conventions.

## Purpose and cadence

Ghostrail makes strong default choices so a repository can run a software factory from one config file (`ghostrail.toml`). Those defaults age quickly as coding agent CLIs, container sandboxes, and automated reviewers evolve.

This log keeps Ghostrail's guidance current on a weekly cadence:

- **Scope:** Six core areas (coding agent headless modes, sandboxing and isolation, CI gates and verification oracles, automated PR review loops, `AGENTS.md` and skill/harness workflows, and actionable recommendations mapped to Ghostrail defaults and docs).
- **Cadence:** Refreshed once per week via a pull request that prepends a new dated entry at the top of the log.
- **Follow-through:** Recommendations that require code changes, default adjustments, or new docs graduate into focused Linear issues or separate pull requests. Every change goes through the normal human merge gate.
- **Evidence standard:** Every claim in this log must cite shipped Ghostrail files, config keys, or verified upstream behavior. Do not record unverified benchmarks or speculative numbers.

## Weekly refresh workflow

The reusable refresh prompt lives at [`prompts/weekly-research.md`](../prompts/weekly-research.md). It follows the same `.ghostrail/result.json` contract as `prompts/resolve-issue.md`, edits only workspace files, and never runs git commands or modifies `.github/workflows/*.yml`.

Two supported ways to run the weekly pass without touching CI/CD workflows:

### Option A: Ghostrail native `#weekly` recurring issue

Ghostrail natively supports recurring issues via `#weekly` in an issue's title or description (`src/loop/recurrence.ts`, see [Recurring issues](index.md#recurring-issues)).

1. Create a tracker issue (Linear or GitHub Issues) that matches your factory's `[source].eligible` filter, with `#weekly` in the title or description (for example: `Weekly software factory research refresh #weekly`).
2. Wire the prompt in one of two ways: set `[agent].prompt = "prompts/weekly-research.md"` in a dedicated factory config so Ghostrail renders the `{{id}}`, `{{title}}`, `{{url}}`, and `{{description}}` placeholders automatically, or if your repo's default `[agent].prompt` is `prompts/resolve-issue.md`, reference `prompts/weekly-research.md` in the issue description and instruct the agent to follow its research workflow, prepend a dated entry to `docs/factory-research.md`, and emit `.ghostrail/result.json` with `"type": "docs"`.
3. Run `ghostrail watch` or `ghostrail run` on your normal schedule. On each `done` outcome (including quiet weeks that record a brief verification entry), Ghostrail opens a pull request on a cycle-tagged branch (`YYYYMMDD-HHMM`), comments when the issue is next eligible (7 days later), and returns the issue to the queue automatically. Merge or close the previous week's research pull request before the next `#weekly` cycle runs so consecutive runs do not open duplicate PRs or collide on the top of `docs/factory-research.md`.

### Option B: Antigravity `/schedule` trigger

If you drive maintenance interactively from Antigravity, create a recurring cron schedule (for example, Mondays at 09:00 UTC: `0 9 * * 1`) that runs the refresh workflow directly:

1. Sync `main` and create a dated feature branch (for example, `docs/factory-research-YYYY-MM-DD`).
2. Follow only the `What to do`, `Writing style`, and `Leave alone` sections of `prompts/weekly-research.md` to inspect current Ghostrail defaults and ecosystem changes across all six areas. Skip the unattended Ghostrail-only instructions in that file (the no-git rule, the `{{id}}`/`{{title}}`/`{{url}}`/`{{description}}` issue placeholders, and the `.ghostrail/result.json` output contract; do not create `.ghostrail/result.json` in `/schedule` runs).
3. Prepend the new dated entry to `docs/factory-research.md`, run `pnpm lint`, `pnpm typecheck`, and `pnpm build`, commit the change, and open a pull request against `main` for human review.

### Autonomy and merge gate

CI/CD workflows under `.github/workflows/*.yml` are intentionally untouched by this cadence. Modifying CI workflows, adding third-party dependencies, or changing public API contracts requires explicit human approval, and every weekly research pull request waits at the human merge gate (`[output].auto_merge = false`).

---

## 2026-12-12: Initial baseline

This baseline captures Ghostrail's shipped architecture and defaults as of December 2026 across all six software factory areas, verified directly against `SPEC.md`, `ghostrail.toml`, `docs/`, `docker/factory.Dockerfile`, and `src/`.

### 1. Coding agent headless modes

Ghostrail routes the agent inner loop through typed connectors under `src/agent/connectors/` (`[agent].kind` in `docs/config.md`):

| Connector | Default binary | Headless invocation | Auth env vars | Self-sandboxed | Budget cap | Tool allowlist | Model flag |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-code` | `claude` | `claude -p <prompt> --output-format json --permission-mode acceptEdits --add-dir .` (optional `--settings`, `--allowedTools`, `--max-budget-usd`, `--model`; omits `--bare` to preserve OAuth tokens) | `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` | Yes | Yes | Yes | Yes |
| `codex` | `codex` | `codex exec - --json --sandbox workspace-write --trust --ephemeral` (prompt over stdin; optional `--model`; avoids deprecated `--full-auto`) | `OPENAI_API_KEY` | Yes | No | No | Yes |
| `antigravity` | `agy` | `agy -p <prompt> --output-format json --sandbox --dangerously-skip-permissions` (optional `--model`, `--print-timeout <N>s`) | `ANTIGRAVITY_API_KEY` | Yes | No | No | Yes |
| `muse` | `muse` | `muse exec --json --prompt-file <path> --trust-workspace --no-session-log --yolo` (optional `--model`) | `MUSE_API_KEY` | Yes | No | No | Yes |

Security and operational notes:

- `agent.binary` and `agent.extra_args` are stripped from repo-committed `ghostrail.toml` and honored only from operator layers (`~/.config/ghostrail/settings.toml`, per-repo deployment overrides, or greenroom; see [Configuration reference](config.md)).
- Only `claude-code` enforces `--max-budget-usd` and `--allowedTools`. For `codex`, `antigravity`, and `muse`, runs that omit cost fields from structured output are charged the full `[guardrails].budget_usd_per_item` against `max_cost_usd_per_run` ([How a tick works](ticks.md)).
- `docker/factory.Dockerfile` currently installs only `@anthropic-ai/claude-code`. Running `codex`, `agy`, or `muse` inside `container` requires a custom image.
- All four connectors parse stdout after process exit (`json` or `jsonl`). Live streaming output (such as `stream-json`) is not yet wired into `ghostrail board`.

### 2. Sandboxing and isolation

Ghostrail isolates each item behind a five-verb backend seam (`provision`, `exec`, `stream`, `result`, `teardown`) validated by a shared backend conformance suite ([Choosing a backend](backends.md)):

- **`local-worktree` (default):** Defaults to `managed_checkout = true`, creating worktrees from a bare clone under Ghostrail's state directory so operator git actions cannot corrupt active runs. Isolation is process-level only: commands inherit the host environment and rely on each agent's own sandbox (`src/backend/policy.ts`).
- **`container`:** Runs one disposable Docker container per item (`src/backend/container.ts`, `src/backend/docker.ts`). The host clones the repo onto the work branch and copies it into `/work` via `docker cp`.
  - Git push executes on the host from a thin git bundle (`src/backend/push-bundle.ts`), so `GH_TOKEN`/`GITHUB_TOKEN` does not need to enter normal agent containers for publish, respond, or merge pushes ([Setup guide](setup.md)).
  - `LINEAR_API_KEY` is never forwarded into containers. Forwarded secrets are passed by variable name (`-e KEY` via `envByName` in `src/backend/docker.ts`), never as `-e KEY=VALUE` in `docker` argv.
  - Staged Claude profiles copy to `/ghostrail-profile` outside `/work` so profile files are never committed.
  - `ghostrail image build` and `ghostrail image update` default to `--pull --no-cache` to keep toolchains fresh.
- **Reserved backends:** `firecracker`, `e2b`, and `remote` are reserved in the config schema and fail with a clear error until implemented.

Observed gaps:

- `dockerRunArgs` (`src/backend/docker.ts`) launches containers as `root` with default Linux capabilities (`docker run -d --name <name> -w /work <image> sleep infinity`), no `--cap-drop=ALL`, no `--security-opt=no-new-privileges`, no `--memory`/`--cpus`/`--pids-limit` caps, and unrestricted outbound network egress.
- The container environment forwarding allowlist is fixed in code (`CONTAINER_DEFAULT_FORWARD_ENV`, which is `DEFAULT_FORWARD_ENV` minus `LINEAR_API_KEY` in `src/factory/build.ts`, plus the active connector's `authEnvVars`) rather than configurable per repository.
- MicroVM (`firecracker`) and cloud sandbox (`e2b`, `remote`) backends are not yet shipped for untrusted or multi-tenant workloads.

### 3. CI gates and verification oracles

Ghostrail runs `[gate].commands` inside the isolated workspace through `CommandGate` (`src/gate/gate.ts`):

- Commands execute sequentially via `sh -c` with `forwardEnv: false`, keeping agent secrets out of test and build processes.
- Execution fails fast on the first non-zero exit code.
- Failing step stdout and stderr are redacted against known secrets (`redactSecrets`) and bounded to `4,000` characters per stream using a 40% head and 60% tail slice (`truncateGateOutput`), preserving both summary headers and failure tails.
- An empty `commands = []` list passes vacuously, supporting content and research factories that have no build step.
- Spec-first verification (`prompts/resolve-issue.md`): code changes author `specs/<short-slug>.spec.md` (`## Problem`, `## Behavior`, `## Unaffected`) before editing implementation code so tests verify an independent behavioral oracle.
- Failure backoff defaults (`docs/config.md`): `max_failures = 3`, `max_transient_failures = 5`, `retry_backoff = "10m"`, and `retry_backoff_cap = "4h"`.

Observed gaps:

- Ghostrail's own `ghostrail.toml` omits `pnpm test:e2e` from `[gate].commands` because `docker/factory.Dockerfile` does not bundle Playwright browser binaries.
- `agent.retry_prompt` is supported in the config schema so retries can receive focused failure-recovery instructions, but `ghostrail.toml` and `ghostrail init code` do not yet ship a default retry prompt.
- Label-only `[source].eligible` filters without `state` or `assignee` can keep re-matching gave-up items; operators should pair `reset_state` and `in_progress_state` with `state` or `assignee` filters ([Configuration reference](config.md)).

### 4. Automated PR review loops

Ghostrail separates automated check/review iteration (`[review]` and `[respond]`) from final merge authority (`[output]`):

- **`[review]` green-gate loop (`src/respond/green-gate.ts`):** Defaults to `wait_for_ci = true`, `reviewers = []` (accepting check names or reviewer bot logins such as `["roborev"]`), `max_fix_attempts = 3`, `open_as_draft_until_green = true`, `settle_window = "60s"`, and optional `notify_assignee`. The pure state machine (`evaluateGreenGate`) moves PRs across `pending`, `needs_fix`, `escalated`, and `green`, writing failing checks and actionable reviewer feedback to `.ghostrail/feedback.md`.
- **`[respond]` loop (`docs/config.md`):** Runs every `5m` by default under `ghostrail watch`. Ignores comments containing `GHOSTRAIL_MARKER`, configured `ignore_authors` (plus built-in `linear` for Linear sources and Ghostrail's own logins), and enforces author trust via `allowed_authors` or `allowed_associations` (default `["OWNER", "MEMBER", "COLLABORATOR"]`).
- **Human merge gate (`SPEC.md`, `docs/config.md`):** `[output].auto_merge` defaults to `false`. The only per-PR exception is an explicit trusted human comment containing `"resolve conflicts and merge"`, pipelined one PR at a time regardless of `concurrency` (`src/respond/merge.ts`).

Observed gaps:

- Ghostrail's own `ghostrail.toml` does not yet configure `[review]` (for example, `reviewers = ["roborev"]` and `open_as_draft_until_green = true`), even though `AGENTS.md` requires green CI and `roborev` on every PR.
- The default `settle_window = "60s"` can mark a PR green before slower external review bots or busy CI runners register their first check run.

### 5. `AGENTS.md` and skill/harness workflows

Ghostrail pairs a concise repository map with an unattended precedence layer:

- **Tier 1 map (`AGENTS.md`):** Managed by `/reporig` (with `CLAUDE.md` bridge), keeping root rules short and routing deeper documentation to `docs/`, `specs/`, and `.agents/references/`.
- **Unattended precedence preamble (`src/agent/preamble.ts`):** `buildUnattendedPreamble` is prepended to rendered prompts across `resolve`, `respond`, `triage`, and `release` passes. It preserves repository coding standards, architecture rules, testing commands, and writing style from `AGENTS.md` while overriding interactive-only stops (`git pull`, branching, committing, pushing, PR creation, and mid-task human approval pauses).
- **Skill distribution (`src/skill/install.ts`):** `ghostrail skill` installs `/ghostrail` across detected coding agents (`--project`, `--check`, `uninstall`), and `ghostrail self-update` updates the CLI and skill together. `ghostrail claude-setup` composes a portable Claude profile (skills, `CLAUDE.md`, settings, without credentials) staged into containers at `/ghostrail-profile`.
- **Vendored skill packs (`.agents/reporig.json`):** Nine commit-pinned packs cover workflow spine (`obra/superpowers`), security review, writing quality, and web craft.

Observed gaps:

- Composed profile staging (`ghostrail claude-setup` to `/ghostrail-profile`) currently supports Claude Code only. `codex`, `antigravity`, and `muse` lack an equivalent cross-agent skill staging path in container mode.
- Workspace instruction trust varies by connector: `codex` passes `--trust`, `muse` passes `--trust-workspace`, and `claude-code` reads `CLAUDE.md` and `AGENTS.md`, while `antigravity` (`agy`) currently passes no explicit workspace-trust flag (`src/agent/connectors/antigravity.ts`).

### 6. Actionable recommendations for Ghostrail defaults and docs

| # | Area | Current shipped state | Recommendation | Target files / config |
| --- | --- | --- | --- | --- |
| 1 | Container hardening | `dockerRunArgs` runs as root with default capabilities and no resource caps (`src/backend/docker.ts`) | Add `--cap-drop=ALL`, `--security-opt=no-new-privileges`, and configurable `--memory`, `--cpus`, and `--pids-limit` defaults; evaluate running `factory.Dockerfile` as a non-root user where compatible with `docker cp` | `src/backend/docker.ts`, `docker/factory.Dockerfile`, `docs/backends.md` |
| 2 | Dogfood `[review]` green-gate | `ghostrail.toml` omits `[review]`, while `AGENTS.md` requires CI and `roborev` | Configure `[review]` in `ghostrail.toml` with `wait_for_ci = true`, `reviewers = ["roborev"]`, and `open_as_draft_until_green = true` | `ghostrail.toml`, `docs/config.md` |
| 3 | External reviewer `settle_window` | Default `settle_window` is `"60s"` (`docs/config.md`) | Document `"120s"` to `"180s"` guidance when external PR review bots are listed in `[review].reviewers` | `docs/config.md`, `docs/factory-research.md` |
| 4 | Multi-agent guardrails | Only `claude-code` enforces `--max-budget-usd` and `--allowedTools`; `factory.Dockerfile` bundles only `claude` | Track upstream budget and tool-allowlist flags for `codex`, `agy`, and `muse` during weekly refreshes and keep connector capability tables current | `docs/config.md`, `docker/factory.Dockerfile`, `src/agent/connectors/` |
| 5 | Retry prompt adoption | `agent.retry_prompt` exists in config schema but is not scaffolded by `ghostrail init code` | Document a concise retry prompt pattern that directs agents to inspect prior gate failure output before editing, and consider scaffolding it in `ghostrail init code` | `docs/setup.md`, `src/init/` |
| 6 | MicroVM and cloud sandboxes | `firecracker`, `e2b`, and `remote` are reserved in schema | Track production readiness and API stability of microVM and cloud sandbox runtimes in weekly entries to inform Ghostrail's next isolation backend | `docs/factory-research.md`, `docs/backends.md` |

---

## Research entry template

Copy this skeleton to the top of the dated entries section (above the previous entry) during each weekly pass:

```markdown
## YYYY-MM-DD: Weekly refresh

Short summary of what changed in Ghostrail or the broader coding agent factory ecosystem since the previous entry.

### 1. Coding agent headless modes
- Verified updates to CLI flags, auth models, structured output, budget caps, or tool allowlists across `claude-code`, `codex`, `antigravity`, and `muse`.

### 2. Sandboxing and isolation
- Updates to `local-worktree`, Docker container hardening, secret forwarding, or microVM and cloud sandbox options (`firecracker`, `e2b`, `remote`).

### 3. CI gates and verification oracles
- Changes to `CommandGate`, spec-first test oracles, retry prompts, failure backoff, or E2E gate coverage.

### 4. Automated PR review loops
- Changes to `[review]` green-gate behavior, `settle_window`, `[respond]` trust gating, or automated reviewer tools (`roborev` and peers).

### 5. `AGENTS.md` and skill/harness workflows
- Updates to `/reporig`, `buildUnattendedPreamble`, `ghostrail skill`, container profile staging, or vendored skill packs.

### 6. Actionable recommendations
| # | Area | Current shipped state | Recommendation | Target files / config |
| --- | --- | --- | --- | --- |
| 1 | ... | ... | ... | ... |
```

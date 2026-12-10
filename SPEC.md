# Ghostrail spec (overview PRD)

Distilled from the research report *An open-source software-factory orchestrator*
(2026-07-23, Linear TJ-1239). This is the design Phase 0 builds toward; it is a
living document, not a frozen contract. Illustrative config shapes below are not
final.

## What it is

Ghostrail is a single CLI where a repo becomes a factory by dropping in one
config file and one prompt. It extracts the loop that already runs in production
(discover eligible tracker work, isolate it, run a sandboxed coding agent that
only writes files, gate against a CI mirror, open a PR, never merge) into
repo-agnostic form with pluggable **agent**, **backend**, and **source**
adapters.

Language: **TypeScript/Node** (decided in TJ-1364).

## The loop stages

Repo-agnostic versions of what the reference bash factory already does:

1. **Discover** eligible work from `[source]`.
2. **Claim** it, idempotently, so parallel runs never double-pick. A single
   global lock means only one run executes at a time.
3. **Provision** an isolated workspace from `[backend]`.
4. **Run** the `[agent]` with a budget and a timeout. The agent only ever writes
   files; the orchestrator does all tracker, git, and PR work.
5. **Gate** against `[gate]`, a mirror of the repo's CI, capturing a per-step
   result.
6. **Route** to one of: **done** (commit, push, open a PR), **blocked** (post the
   agent's questions to the tracker, reassign to a human, discard the branch), or
   **failed** (comment the reason, reset, discard).
7. A separate **respond** pass folds human PR and tracker comments back in, using
   hidden markers and per-PR watermarks so it acts only on new comments and never
   on its own. One comment phrase, "resolve conflicts and merge", is a
   per-PR, human-issued exception: respond resolves that PR's conflicts with
   the base branch and merges it. Requests like this across different PRs are
   pipelined one at a time regardless of `[guardrails].concurrency`, so two
   never race the same base branch.

`auto_merge` defaults to false and is unrelated to the exception above: the
human gate is still the merge, issued per PR by a human's own comment rather
than a standing config switch.

## The three adapter seams

- **`[source]`** — where work comes from. Built-in: Linear. Later: GitHub Issues,
  optionally Beads for a dependency-aware queue.
- **`[agent]`** — the inner loop. Built-in: `claude-code` headless (`claude -p`,
  scoped tools, budget, timeout, streamed transcript). Later: Strands, ACP, or a
  PTY-wrapped CLI.
- **`[backend]`** — isolation, the "optionality for back ends." The single most
  important design choice. Five verbs: `provision`, `exec`, `stream`, `result`,
  `teardown`. Rungs from fastest to strongest:
  - `local-worktree` — a git worktree in the current environment. Fastest, least
    isolated, the zero-infra quickstart default.
  - `container-per-run` — a fresh disposable container per issue on its own
    branch. The safe default for the shipped tool.
  - `firecracker` / `e2b` — a microVM per issue for untrusted or multi-tenant
    use.
  - `remote` — hand the run to a cloud sandbox.

  Both `local-worktree` and `container-per-run` are first-class in Phase 0; the
  rest are Phase 1.

## Illustrative config: `ghostrail.toml`

```toml
[factory]
name = "fix-bugs"
base_branch = "main"
# source = "https://github.com/o/r.git"   # optional: clone fresh per run, keep no local checkout

[source]                      # where work comes from
kind = "linear"               # linear | github-issues | beads
team = "TJ"                   # the Linear team key (required)
project = "my-project"        # optional: scope to a Linear project
# assignee: "unassigned" | "me" (the factory's bot user) | a user email/id.
# Assigning issues to a dedicated bot user is the recommended enqueue signal.
eligible = { state = "Todo", label = "factory", assignee = "unassigned" }

[agent]                       # the inner loop
kind = "claude-code"          # claude-code | strands | acp | pty:<cmd>
prompt = "prompts/resolve-issue.md"
allowed_tools = ["Read", "Edit", "Write", "Bash", "Grep", "Glob"]

[backend]                     # isolation, the optionality layer
kind = "local-worktree"       # local-worktree | container | firecracker | e2b | remote

[gate]                        # the oracle, mirrors CI
commands = ["pnpm install --frozen-lockfile", "pnpm lint", "pnpm typecheck", "pnpm test:unit", "pnpm build"]

[guardrails]
max_items_per_run = 3
budget_usd_per_item = 3
timeout = "30m"
max_cost_usd_per_run = 5
claim_ttl = "2h"
concurrency = 1               # items processed at once per tick (1 = sequential)

[output]
open_pr = true
auto_merge = false            # hard default; a human owns merge
branch_prefix = "ghostrail"   # work branches: ghostrail/<id>-<slug> (neutral, not "fix")
commit_type = "chore"         # default conventional-commit type; the agent can override per issue

[triage]                      # optional: `ghostrail triage` splits large issues
prompt = "prompts/triage.md"  # the agent writes a decomposition plan
eligible = { state = "Todo", label = "triage", assignee = "me" }
```

## Observability

A local store records every run as **run rows** (small, fixed schema, safe to
ship) folded from an append-only **event stream** (which captures run metadata
and gate step output, so a crashed mid-stage run still leaves a trail). Separate
per-run blob **artifacts** (prompt, transcript, full diff) are planned but not
yet wired into the store. `ghostrail board` serves a static page plus a small
read API over that store, bound to loopback by default. Local, remote, and cloud
store modes share one schema.

## Phase 0 exit criteria

- Runs locally with `local-worktree` and `container-per-run` backends.
- Supports both code repositories (with CI-mirrored gates) and content/research
  repositories (draft PRs, no code gate).
- Self-hosts on the ghostrail repo (dogfood), so the project keeps building
  itself.
- Ships the local run store + board and a global account-settings / artifacts
  store shared across factory instances.

## Open questions

Tracked in the "Research & direction" epic: Claude-only vs agent-agnostic scope;
default backend for the quickstart; labels vs a graph queue; how deep the
aistacks integration goes; whether a dark-factory (auto-merge) path ever ships;
how far the self-improvement loop reaches; whether the hosted board ever takes
redacted artifacts.

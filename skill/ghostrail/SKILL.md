---
name: ghostrail
description: Drive ghostrail (the software factory) from inside this repo. Use when the user types /ghostrail, or asks to set up, customize, check, or run a ghostrail factory — scaffolding ghostrail.toml and prompts, tailoring the scaffolded prompts and gate commands to this codebase, diagnosing a broken setup, or kicking off a run/respond/triage tick.
user-invocable: true
argument-hint: "[customize | init | doctor | status | run | respond | triage]"
license: Apache-2.0
metadata:
  version: 0.2.0
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(npx ghostrail *)
  - Bash(ghostrail *)
  - Bash(git *)
  - Bash(ls *)
  - Bash(cat *)
  - Bash(docker images *)
  - Bash(gh auth status *)
---

# /ghostrail — drive the factory from the repo

Ghostrail turns this repo into a software factory: it finds eligible tracker
work, isolates it, runs a sandboxed coding agent that only writes files, gates
the result against a mirror of CI, and opens a pull request. It never merges.

Dispatch on the argument. With no argument, run **doctor** and then say what the
useful next step is.

## Resolving the CLI (do this first, every time)

Pick the first that works and reuse it for the whole session:

1. `ghostrail --help` (a global install)
2. `npx ghostrail --help` (published package)
3. A local dev checkout, if this *is* the ghostrail repo: `node dist/bin.js --help`

Refer to the chosen form as `<GR>` below. If none work, say so and stop; do not
hand-roll the factory's behavior.

---

## customize

The headline command. `ghostrail init` scaffolds deliberately generic prompts;
this tailors them to *this* repo. Never guess: read before proposing.

1. **Confirm the setup exists.** If there is no `ghostrail.toml`, say so and
   offer to run **init** first.
2. **Survey the repo.** Gather evidence, don't assume:
   - Language and layout: manifest files, workspace/monorepo config, `src/` shape.
   - **Real CI commands** — read the CI workflow (e.g. `.github/workflows/*.yml`)
     and the package scripts. The gate must mirror CI, in CI's order, including
     any env vars a build step needs.
   - Test conventions: framework, where tests live, naming.
   - House style: a `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`, or lint config.
3. **Propose edits, then apply on approval.** Show a concrete diff for:
   - `prompts/resolve-issue.md` — the stack, the layout, where code and tests
     live, the project's conventions, and the exact lint/typecheck/test commands
     the agent should run. Keep the `.ghostrail/result.json` contract intact.
   - `prompts/respond.md` — same context; keep it reading `.ghostrail/feedback.md`.
   - `prompts/triage.md` — what a right-sized issue looks like in this codebase.
   - `[gate].commands` — mirroring CI exactly.
   - `[source]` — the team/project/label/assignee filters, if you can tell what
     they should be. Ask rather than invent tracker identifiers.
4. **Do not touch** `[output].auto_merge` (it must stay `false`) or invent
   credentials.

State plainly what you changed and what still needs a human (tracker IDs, tokens).

---

## init

Scaffold the factory into this repo, then hand off to **customize**.

1. Choose the template from the repo's nature, and say why:
   - `code-local` — a code repo (gated by CI, opens PRs).
   - `content-loop` — a writing/content repo (no code gate, draft PRs).
2. Run `<GR> init <template>`. It is non-clobbering: existing files are kept
   unless `--force`. Report what was written vs kept.
3. Tell the user the two things the scaffold can't know (repo-specific prompt
   detail and the tracker filters), and offer to run **customize** now.

### Already initialized? Check for template drift

If the repo already has `ghostrail.toml` and `prompts/`, do not re-run a bare
`init` and report "0 files written" as if nothing were wrong. Run:

```
<GR> init <template> --diff
```

It is read-only. It reports each scaffolded file as up to date, locally
customized, safe to take, a conflict, or missing, using the baseline recorded in
`ghostrail.template.json`. Summarize the rows that are not up to date, show the
`diff` command it printed, and offer to merge template changes in by hand.

Never suggest `--force` as the way to take a template update: it overwrites every
file, destroying the gate commands, tracker filters, and prompt edits that
**customize** wrote. Merging by hand is the correct path.

If it reports no recorded baseline, the repo predates provenance. Re-running a
bare `<GR> init` once adopts a baseline for every file that still matches the
template exactly, which is safe and improves later diffs.

---

## doctor

Diagnose a setup without changing anything. Check and report each, with the fix:

- **CLI** — which form resolved, and its `<GR> version`.
- **Config** — `ghostrail.toml` present, and it parses. Any ghostrail command
  prints config errors with a dotted path; use that to point at the exact key.
- **Prompts** — every path referenced by `[agent].prompt`, `[respond].prompt`,
  and `[triage].prompt` exists.
- **Gate** — `[gate].commands` is non-empty for a code factory, and the commands
  actually exist in the project's scripts.
- **Credentials** — report which of `LINEAR_API_KEY`, `GH_TOKEN`/`GITHUB_TOKEN`,
  and `ANTHROPIC_API_KEY` **or** `CLAUDE_CODE_OAUTH_TOKEN` are set. Report only
  set/unset, **never print a value**. Note that `ANTHROPIC_API_KEY` wins over the
  OAuth token, so it must be unset to bill a Pro/Max subscription. Remember they
  can come from a file as well as the environment: `~/.config/ghostrail/secrets.env`
  and a repo's `.ghostrail.env`, which beat an exported variable of the same name.
  When something is missing, the fix to suggest is `ghostrail secrets-setup --write`,
  which scaffolds that file and opens it in the user's editor. Never offer to fill
  in a value yourself.
- **GitHub** — `gh auth status` succeeds.
- **Container backend**, if `[backend].kind = "container"` — the configured
  `image` exists locally (`docker images`). If not, the fix is
  `ghostrail image build` (add `--tag` when the config names something other
  than `ghostrail-factory:local`). No repo checkout is needed; the Dockerfile
  ships in the package. A `local-worktree` factory needs no image at all, so do
  not report a missing one as a problem.

Finish with a short ordered list of what to fix first.

---

## status

Read-only picture of the factory: the configured queues (source/triage
eligibility filters), and recent runs from the local store under `.factory/`
(`events.ndjson`). Summarize the last few runs and their outcomes. For a live
view, suggest `<GR> board`.

---

## run · respond · triage

Passthroughs. Before executing, state what will happen and confirm, because these
act on real tracker items and can open real pull requests.

- `run` — one tick over the fix queue. **If `[output].open_pr` is true, this opens
  a real PR.** Suggest a dry run first (`open_pr = false`) for a new setup.
- `respond` — folds new PR and tracker comments into existing factory branches.
- `triage` — decomposes large issues into sub-issues (creates real tracker items).

Run `<GR> <command>` and summarize the resulting JSON: per item, the state
(`done` / `blocked` / `failed` / `noop` / `skipped`), the gate steps if present,
and any PR URL. On failure, quote the actual error rather than paraphrasing.

---

## Rules

- **Never** set `auto_merge = true` or merge a factory PR. A human owns merges.
- **Never** print or commit a secret. Report credentials as set/unset only.
- Prefer editing the scaffolded prompts over rewriting them; they already encode
  the `.ghostrail/result.json` and `.ghostrail/triage.json` contracts the factory
  depends on, and breaking those breaks the loop.
- When you don't know a tracker identifier (team key, project, labels), ask.

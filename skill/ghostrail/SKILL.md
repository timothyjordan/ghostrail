---
name: ghostrail
description: Drive ghostrail (the software factory) from inside this repo. Use when the user types /ghostrail, or asks to install, set up, customize, check, or run a ghostrail factory: running a guided first-time setup wizard, scaffolding ghostrail.toml and prompts, tailoring the scaffolded prompts and gate commands to this codebase, carrying a later template improvement into prompts you have customized, diagnosing a broken setup, or kicking off a run/respond/triage/learn tick.
user-invocable: true
argument-hint: "[setup | customize | init | update | doctor | status | run | respond | triage | learn | release]"
license: Apache-2.0
metadata:
  version: 0.9.0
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

# /ghostrail: drive the factory from the repo

Ghostrail turns this repo into a software factory: it finds eligible tracker
work, isolates it, runs a sandboxed coding agent that only writes files, gates
the result against a mirror of CI, and opens a pull request. It never merges.

Dispatch on the argument. With no argument: if neither `ghostrail.toml` nor `.ghostrail-config` exists in this repo, run **setup**; otherwise run **doctor** and say what the useful next step is.

## Resolving the CLI (do this first, every time)

Pick the first that works and reuse it for the whole session:

1. `ghostrail --help` (a global install)
2. `npx ghostrail --help` (published package)
3. A local dev checkout, if this *is* the ghostrail repo: `node dist/bin.js --help`

Refer to the chosen form as `<GR>` below. If `ghostrail` is not installed yet during **setup**, run `npx ghostrail install` first (it installs the CLI globally and installs this skill without blocking on stdin). If none work outside **setup**, say so and stop; do not hand-roll the factory's behavior.

## setup

Guided end-to-end onboarding wizard for a new repository. Walk the user through every step concisely, inferring defaults from the repo so you only ask what cannot be detected.

1. **Ensure the CLI is installed.** Check `ghostrail --version`. If missing, run `npx ghostrail install` so the CLI is on PATH and `/ghostrail` is installed for detected coding agents.
2. **Survey the repository before asking questions.** Inspect:
   - Whether this is a `code` repo (source files, tests, CI workflows) or a `content` repo (writing/docs, no code gate).
   - `git remote get-url origin` (to infer `owner/repo` if using GitHub Issues) and the default branch (`git symbolic-ref refs/remotes/origin/HEAD` or `git branch`).
   - `.github/workflows/*.yml`, manifest files (`package.json`, `pyproject.toml`, `Cargo.toml`, etc.), test conventions, and `AGENTS.md` / `CLAUDE.md`.
3. **Ask the user to confirm the few choices you cannot infer** (in one short, structured prompt):
   - **Template:** confirm `code` or `content` (propose your inferred choice).
   - **Config location:** in-repo (`ghostrail.toml` + `prompts/` committed) or `--greenroom <dir>` (kept outside a public repo via a gitignored `.ghostrail-config` pointer).
   - **Issue tracker (`[source]`):** `github-issues` (propose inferred `owner/repo`) or `linear` (ask for team key and optional project), plus eligibility style (a label such as `factory`, or a dedicated bot user with `assignee = "me"`).
   - **Coding agent (`[agent].kind`):** `claude-code` (default), `codex`, `antigravity`, or `muse`.
   - **Isolation backend (`[backend].kind`):** `local-worktree` (zero-infra default, fastest start) or `container` (fresh disposable Docker container per run).
4. **Scaffold and customize.**
   - Run `<GR> init <template>` (adding `--greenroom <dir>` if chosen).
   - Immediately run the **customize** workflow below: propose concrete diffs for `ghostrail.toml` (`[source]`, `[agent]`, `[backend]`, `[gate].commands` mirroring real CI) and `prompts/*.md` (editing only outside `<!-- ghostrail:managed -->` markers), then apply on approval.
5. **Set up credentials safely (never ask for secrets in chat).**
   - Run `<GR> secrets-setup --write --no-edit` to create or top up `~/.config/ghostrail/secrets.env` (mode `600`). Never read, print, or ask the user to paste secret values into chat.
   - Run `<GR> doctor --quick` to see which credentials are still unset, then tell the user the exact keys to uncomment in `~/.config/ghostrail/secrets.env` (or a gitignored `.ghostrail.env` in this repo) and where to get each:
     - `GH_TOKEN`: `github.com/settings/tokens` (classic token with `repo` scope; optional on `local-worktree` if already signed in with `gh auth login` and `git`; needed for containers, bot accounts, or headless hosts).
     - `LINEAR_API_KEY`: `linear.app/settings/account/security` (personal API key with Write access; required for Linear).
     - Agent auth for the chosen connector: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token` for Pro/Max) or `ANTHROPIC_API_KEY` (API billing, wins if both are set), or `OPENAI_API_KEY` (`codex`), `GEMINI_API_KEY` (with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`) or `AGY_ADC_AUTH=true` (`antigravity`), or `MUSE_API_KEY` (`muse`). Note that on `local-worktree`, `antigravity`, `codex`, and `muse` can use an existing host CLI login (`agy`, `codex login`, `muse`) without setting an API key.
   - Pause and ask the user to confirm once they have saved their credentials.
6. **Build container image (only if `backend.kind = "container"`).** Check `docker images` and offer to run `<GR> image build` if `ghostrail-factory:local` is not built yet.
7. **Verify with `doctor`.** Run `<GR> doctor` (full live probe of agent, tracker, gate, and backend) and work through any "fix first" item until every check passes.
8. **Hand off (confirm-first).** Confirm `[output].auto_merge` is `false`, summarize the ready setup, and suggest next steps: label one small test issue and run `<GR> run` (or `<GR> start --interval 5m` + `<GR> board`). Never run `run`, `respond`, `triage`, `learn` (without `--dry-run`), or `release` until the user explicitly confirms.

## customize

The headline command. `ghostrail init` scaffolds deliberately generic prompts;
this tailors them to *this* repo. Never guess: read before proposing.

1. **Confirm the setup exists.** If there is no `ghostrail.toml`, say so and
   offer to run **init** first.
2. **Survey the repo.** Gather evidence, don't assume:
   - Language and layout: manifest files, workspace/monorepo config, `src/` shape.
   - **Real CI commands:** read the CI workflow (e.g. `.github/workflows/*.yml`)
     and the package scripts. The gate must mirror CI, in CI's order, including
     any env vars a build step needs.
   - Test conventions: framework, where tests live, naming.
   - House style: a `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`, or lint config.
3. **Propose edits, then apply on approval.** Show a concrete diff for:
   - `prompts/resolve-issue.md`: the stack, the layout, where code and tests
     live, the project's conventions, and the exact lint/typecheck/test commands
     the agent should run. Keep the `.ghostrail/result.json` contract intact.
   - `prompts/respond.md`: same context; keep it reading `.ghostrail/feedback.md`.
   - `prompts/triage.md`: what a right-sized issue looks like in this codebase.
   - `prompts/learn.md` and `[learn]`: optional self-improvement pass (off until
     configured). Set `[learn].targets` to the prompt, rule, or doc files the
     learn pass may update, keep `prompts/learn.md` reading
     `.ghostrail/learn-context.md` and writing `.ghostrail/learn-notes.md` and
     `.ghostrail/result.json`, and leave `ghostrail.toml` and
     `.github/workflows/**` out of `targets` unless the user explicitly wants
     privileged proposals.
   - `prompts/release.md` and `[release]`: only if the user wants a "release"
     button on the dashboard (off by default: no `[release]` section means no
     button). If they do, work out what a release concretely means for *this*
     repo (an npm publish, a build artifact uploaded somewhere, or both) from
     its actual CI/release workflow, not a guess, and write that into the
     prompt. `[release]` has no `every`: it never runs on a schedule, only from
     `ghostrail release` or the dashboard button.
   - `[gate].commands`: mirroring CI exactly.
   - `[source]`: the team/project/repo/label/assignee filters, if you can tell what
     they should be. Ask rather than invent tracker identifiers.
4. **Managed regions are structural. Never edit inside one.** A scaffolded
   prompt marks the parts ghostrail owns:

   ```markdown
   <!-- ghostrail:managed id="result-contract" -->
   ...ghostrail's text...
   <!-- /ghostrail:managed -->
   ```

   Rewrite anything *outside* those markers freely: that is the whole point of
   customize. Inside one, change nothing, and never move, rename, reorder, or
   delete a marker. Those regions are how `<GR> init --update` carries a later
   template fix into this repo without touching your wording; editing one turns
   a silent merge into a conflict you have to port by hand forever after. If a
   managed region genuinely blocks this repo, say so rather than editing it.
5. **Do not touch** `[output].auto_merge` (it must stay `false`) or invent
   credentials.
6. **Never run `<GR> run`, `<GR> triage`, `<GR> respond`, or `<GR> learn` (without `--dry-run`) to check your edits.**
   Those act on real tracker items or open real pull requests, per the confirm-first rule under **run ·
   respond · triage · learn · release** below, and that rule has no "just checking" exception:
   zero eligible items still means the command executed for real. If you want
   to confirm `ghostrail.toml` still parses, read it back and reason about it,
   or ask the user before running anything beyond `<GR> --help`-style
   inspection; do not treat execution as a substitute for reading.

State plainly what you changed and what still needs a human (tracker IDs, tokens).

## init

Scaffold the factory into this repo, then hand off to **customize**.

1. Choose the template from the repo's nature, and say why:
   - `code`: a code repo (gated by CI, opens PRs).
   - `content`: a writing/content repo (no code gate, draft PRs).
2. Run `<GR> init <template>`. It is non-clobbering: existing files are kept
   unless `--force`. Report what was written vs kept.
3. Tell the user the two things the scaffold can't know (repo-specific prompt
   detail and the tracker filters), and offer to run **customize** now.

### Already initialized? Check for template drift

If the repo already has `ghostrail.toml` and prompts, do not re-run a bare
`init` and report "0 files written" as if nothing were wrong. See **update**
below.

Never suggest `--force` as the way to take a template update: it overwrites
every file, destroying the gate commands, tracker filters, and prompt edits that
**customize** wrote.

## update

Carry a template improvement into a repo that has customized its prompts. Run:

```bash
<GR> init <template> --update
```

It does as much as it can prove, in three steps.

**Files this repo never edited** (proved by the baseline in
`ghostrail.template.json`) are taken whole.

**Managed regions inside a customized file are merged in place.** A region the
repo never edited is rewritten from the template, and a region the template
added is inserted. The file's editable text is never touched, and the file's own
baseline is deliberately not re-recorded, so the customization stays protected.

**Everything left over is reported**, as before: the placeholders and result
fields the template gained that the repo's copy still lacks.

```text
  ghostrail/prompts/resolve-issue.md
    customized:
      updated         result-contract
      inserted        prior-discussion
      edited locally  item  (left alone; port it by hand)
      placeholder     {{description}}
```

The first two lines already happened; you do not need to do anything about them
beyond telling the user. The rest is your job, and it is not a text merge.

`edited locally` means someone edited inside a region ghostrail owns, so it was
left alone rather than overwritten. Port the template's version of that region
into the repo's copy by hand, keeping any local change that was deliberate. It
keeps being reported until the region matches the template exactly.

`unplaceable` means the template added a region and this file shares no managed
region to anchor it against.

`adopting regions: N/M` means the file has markers but no recorded baselines
yet, so nothing could be merged. See **adopting regions** below.

### Adopting regions in a repo that predates them

A prompt scaffolded before regions existed has no markers, so `--update` says
nothing about them and behaves exactly as it always did. Getting such a repo
onto regions is a one-time guided pass, and it is incremental: you do not have
to finish it in one go.

1. **Add the markers**, around the text in the repo's copy that already
   corresponds to each region. Read the template's copy to see the region ids
   and what each one covers, then wrap the repo's own equivalent text. Do not
   reword anything while doing this; you are only marking boundaries.
2. **Bring each managed region to the template's current text.** This is the
   same hand port the signal report has always asked for, done once. Keep the
   repo's wording *outside* the markers; inside them, the template's text wins,
   because that is what ghostrail is taking ownership of.
3. **Re-run `<GR> init <template> --update`.** Every region that now matches the
   template is recorded, and the report says how many. Regions you have not
   ported yet are reported again.

The useful part is that step 3 does not need step 2 to be complete. As soon as
*one* region matches, that file has baselines, so a region the template added
gets inserted automatically on the next run and only the regions you actually
still differ on keep asking for attention. Repeat until the file reports
`customized, nothing to take`.

Never do this by taking the template's whole file. That throws away the
customization, which is the thing the whole design exists to protect. A customized prompt can
be a near-total rewrite that still needs the same one-line addition, so port the
**intent**, not the template's wording:

1. Read the template's copy of the file to see how it uses the signal. The path
   is printed by `<GR> init <template> --diff`.
2. Read the repo's copy and find where the same idea belongs *in its structure*.
3. Add it in the repo's own voice. A placeholder goes where that content is
   wanted (`{{description}}` under the issue's ID/title/link block). A result
   field goes on the matching line of the result-document list, with a
   description written to match the surrounding entries.
4. Never reformat, reorder, or "tidy" the rest of the file. The customization is
   deliberate. Your diff should be as small as the signal count implies.
5. Re-run `<GR> init <template> --update` and confirm it now reports
   `customized, nothing to take`.

Never place a signal by editing inside a managed region, and never delete a
marker to make a report go away. The markers are what make the next update a
merge instead of another hand port.

Verify a placeholder actually renders before anyone spends a run on it:

```bash
node -e 'import("URL_TO_PROMPT_JS").then(({renderPrompt})=>{
  const t=require("fs").readFileSync("PATH/TO/PROMPT.md","utf8");
  const o=renderPrompt(t,{id:"TJ-1",title:"t",url:"u",description:"BODY"});
  console.log(o.match(/\{\{[a-z]+\}\}/g) ?? "no unrendered placeholders");
})'
```

Two things to tell the user plainly:

- **The installed template is the last published release.** A repo can be
  current with it and still behind `main`. The `--update` header names the
  version it compared against; repeat that in your summary.
- **A repo with no baseline gets signals but no writes.** Without a recorded
  baseline nothing can be *shown* to be untouched, so `--update` will not
  overwrite anything. Re-running a bare `<GR> init` once adopts a baseline for
  every file that still matches the template exactly, which is safe and makes
  later updates able to write.

## doctor

Run `<GR> doctor` and relay its output. It probes the setup itself (including a
real agent call inside the configured backend and a lightweight tracker query, not
just presence checks), so describe what it actually did rather than re-deriving
checks here (that would drift from what the command does). It never prints a
credential value, only names and outcomes. Add `--quick` when the operator wants
a fast, no-network answer instead (it will say plainly which checks it skipped).
Add `--json` when the output needs to be machine-parsed (e.g. for the board).

`doctor` reports whether `ghostrail.toml` parses, so there is never a reason to
run `<GR> run`, `<GR> triage`, `<GR> respond`, or `<GR> learn` just to surface a
parse error; those execute for real even with zero eligible items.

`doctor` exits non-zero when any check fails, and prints an ordered "fix first"
list; lead with that list, then offer to walk through it one item at a time.

## status

Read-only picture of the factory: run `<GR> status` for registered watch flags
and service state, inspect the configured queues (source/triage eligibility
filters), and check recent runs in the repo's state directory
(`<XDG_STATE_HOME or ~/.local/state>/ghostrail/repos/<repo-key>/`, or under
`$GHOSTRAIL_HOME/state` when set). Summarize the last few runs and their
outcomes. For a live view, suggest `<GR> board`.

## run · respond · triage · learn · release

Passthroughs. Before executing, state what will happen and confirm, because these
act on real tracker items and can open real pull requests. This confirmation is
required every time, including when the only goal is to see whether config
parses or a prompt renders: "0 eligible items, nothing happened" is still a
real execution, not a no-op you were entitled to skip asking about.

- `run`: one tick over the fix queue. **If `[output].open_pr` is true, this opens
  a real PR.** Suggest a dry run first (`open_pr = false`) for a new setup.
- `respond`: folds new PR and tracker comments into existing factory branches.
- `triage`: decomposes large issues into sub-issues (creates real tracker items).
- `learn`: scans merged base-branch human edits and review comments, then opens
  or refreshes a `learn/<identifier>` PR editing only `[learn].targets` (requires
  a `[learn]` section). Suggest `<GR> learn --dry-run` first to preview
  candidates without invoking the agent or opening PRs, and use
  `<GR> learn --once <filter>` to test a single candidate.
- `release`: cuts a real release right now, per `[release].prompt` (requires
  a `[release]` section). Whatever that prompt does (a version bump, a tag
  push, a publish) happens for real; confirm even more deliberately than for
  `run`, since a release is usually the hardest of these to undo.

Run `<GR> <command>` and summarize the resulting JSON: per item, the state
(`done` / `learned` / `blocked` / `failed` / `noop` / `skipped`), the gate steps
if present, any `privilegedChanges` flagged by `learn`, and any PR URL. On
failure, quote the actual error rather than paraphrasing.

## Rules

- **Never** set `auto_merge = true` or merge a factory PR. A human owns merges.
- **Never** print or commit a secret. Report credentials as set/unset only.
- **Never** run `run`, `triage`, `respond`, `learn` (without `--dry-run`), or
  `release` without asking first, including from inside **customize**, **init**,
  **update**, or **doctor**. Verifying that a config or prompt change is
  well-formed is never a reason to skip the confirmation those commands require.
- Prefer editing the scaffolded prompts over rewriting them; they already encode
  the `.ghostrail/result.json` and `.ghostrail/triage.json` contracts the factory
  depends on, and breaking those breaks the loop.
- When you don't know a tracker identifier (team key, project, labels), ask.

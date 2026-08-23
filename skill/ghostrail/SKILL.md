---
name: ghostrail
description: Drive ghostrail (the software factory) from inside this repo. Use when the user types /ghostrail, or asks to set up, customize, check, or run a ghostrail factory — scaffolding ghostrail.toml and prompts, tailoring the scaffolded prompts and gate commands to this codebase, carrying a later template improvement into prompts you have customized, diagnosing a broken setup, or kicking off a run/respond/triage tick.
user-invocable: true
argument-hint: "[customize | init | update | doctor | status | run | respond | triage]"
license: Apache-2.0
metadata:
  version: 0.4.0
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
5. **Never run `<GR> run`, `<GR> triage`, or `<GR> respond` to check your edits.**
   Those act on real tracker items, per the confirm-first rule under **run ·
   respond · triage** below, and that rule has no "just checking" exception:
   zero eligible items still means the command executed for real. If you want
   to confirm `ghostrail.toml` still parses, read it back and reason about it,
   or ask the user before running anything beyond `<GR> --help`-style
   inspection; do not treat execution as a substitute for reading.

State plainly what you changed and what still needs a human (tracker IDs, tokens).

---

## init

Scaffold the factory into this repo, then hand off to **customize**.

1. Choose the template from the repo's nature, and say why:
   - `code` — a code repo (gated by CI, opens PRs).
   - `content` — a writing/content repo (no code gate, draft PRs).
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

---

## update

Carry a template improvement into a repo that has customized its prompts. Run:

```
<GR> init <template> --update
```

It writes only files this repo never edited (proved by the baseline in
`ghostrail.template.json`), and it never touches a customized file. For those it
prints **signals**: what the template gained that the repo's copy lacks.

```
  ghostrail/prompts/resolve-issue.md
    customized, and the template gained:
      placeholder   {{description}}
      result field  "testPlan"
```

Placing those is your job, and it is not a text merge. A customized prompt can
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

Verify a placeholder actually renders before anyone spends a run on it:

```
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

---

## doctor

Diagnose a setup without changing anything. Check and report each, with the fix:

- **CLI** — which form resolved, and its `<GR> version`.
- **Config** — `ghostrail.toml` present, and it parses. Read it yourself first:
  most syntax and shape problems (bad TOML, a misnamed table, a wrong type) are
  visible without running anything. Only `<GR> run`, `<GR> triage`, and
  `<GR> respond` surface the dotted-path parse error the CLI produces, and they
  execute for real even with zero eligible items, so getting that message is
  not a free action — treat it exactly like the "run · respond · triage"
  section requires: state what you're about to do and get confirmation first,
  never run one silently "just to check parsing."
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
act on real tracker items and can open real pull requests. This confirmation is
required every time, including when the only goal is to see whether config
parses or a prompt renders: "0 eligible items, nothing happened" is still a
real execution, not a no-op you were entitled to skip asking about.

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
- **Never** run `run`, `triage`, or `respond` without asking first, including
  from inside **customize**, **init**, **update**, or **doctor** — verifying
  that a config or prompt change is well-formed is never a reason to skip the
  confirmation those commands require.
- Prefer editing the scaffolded prompts over rewriting them; they already encode
  the `.ghostrail/result.json` and `.ghostrail/triage.json` contracts the factory
  depends on, and breaking those breaks the loop.
- When you don't know a tracker identifier (team key, project, labels), ask.

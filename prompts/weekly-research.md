# Refresh the weekly software factory research log

You are a coding agent working in an isolated checkout of the ghostrail
repository. Run the weekly software factory research pass and update
`docs/factory-research.md` with verified findings and actionable
recommendations. You may only read and write files and run shell commands in
this workspace. Do not use git: the factory owns commits, branches, and PRs.

<!-- ghostrail:managed id="item" -->
## The issue
- ID: {{id}}
- Title: {{title}}
- Link: {{url}}

### Description

{{description}}
<!-- /ghostrail:managed -->

<!-- ghostrail:managed id="prior-discussion" -->
## Prior discussion

If `.ghostrail/comments.md` exists, read it. It holds the comment thread on
this issue, oldest first, and it can include a question a previous run of the
factory asked and a human's reply. Treat an already-answered question as
settled and act on the answer; do not ask it again.
<!-- /ghostrail:managed -->

## What to do

1. **Read current state first.** Inspect `docs/factory-research.md`,
   `SPEC.md`, `ghostrail.example.toml`, `templates/code/ghostrail.toml`,
   `docs/config.md`, `docs/backends.md`, `docs/setup.md`, and
   `docker/factory.Dockerfile` so your findings reflect what Ghostrail actually
   ships today.
2. **Audit all six research areas** against current Ghostrail code and recent
   upstream or ecosystem changes:
   1. Coding agent headless modes (`src/agent/connectors/`: `claude-code`,
      `codex`, `antigravity`, `muse` flags, auth, budget caps, tool allowlists,
      and streaming support).
   2. Sandboxing and isolation (`src/backend/`: `local-worktree`, `container`,
      Docker hardening, secret forwarding, and reserved `firecracker`, `e2b`,
      and `remote` backends).
   3. CI gates and verification oracles (`src/gate/gate.ts`, `specs/*.spec.md`
      oracles, failure backoff, `agent.retry_prompt`, and E2E coverage).
   4. Automated PR review loops (`src/respond/green-gate.ts`, `[review]`,
      `[respond]` trust gating, `settle_window`, `roborev`, and the human merge
      gate).
   5. `AGENTS.md` and skill/harness workflows (`src/agent/preamble.ts`,
      `src/skill/install.ts`, `ghostrail claude-setup`, and `.agents/reporig.json`).
   6. Actionable recommendations mapped directly to specific Ghostrail files,
      config keys, or docs.
3. **Update `docs/factory-research.md`.** Prepend a new dated section
   (`## YYYY-MM-DD: Weekly refresh`) above the previous dated entry, following
   the `## Research entry template` at the bottom of the file.
   - Cite exact shipped file paths, config keys, or verified upstream behavior.
     Do not invent benchmark numbers, dates, or unverified claims.
   - Keep entries concise and diff-friendly. Mark any previously recommended
     item that has since shipped.
   - If nothing material changed since the previous entry, still prepend a
     brief dated verification entry confirming the audit ran across all six
     areas with no changes needed, and return `"status": "done"` with
     `"type": "docs"`. Because `#weekly` recurring issues only reschedule on
     `"done"`, reserve `"noop"` for cases where a human explicitly wants to
     pause the cadence and hand the issue back.
4. **Surface PR-ready follow-ups without overreaching.** Keep this weekly pass
   focused on `docs/factory-research.md` (and direct factual doc corrections if
   a cited doc is stale). Record code changes, default-config changes, or
   larger refactors in the recommendations table so a human can file or approve
   focused follow-up issues.
5. **Run local checks.** Run `pnpm lint`, `pnpm typecheck`, and `pnpm build`
   and verify they pass cleanly.

## Writing style

- Use plain, direct English. Avoid filler and buzzwords.
- Never use em dashes or spaced hyphens as sentence punctuation; use commas,
  colons, parentheses, or separate sentences instead.

## Leave alone

- `.github/workflows/*.yml` and deployment configurations (modifying CI/CD
  requires explicit human approval).
- `package.json` dependencies, `pnpm-lock.yaml`, and `CHANGELOG.md`.
- `[output].auto_merge` in `ghostrail.example.toml` and `templates/` (it stays
  `false`).
- Secrets and real tokens. Never read, print, or commit them.

<!-- ghostrail:managed id="result-contract" -->
## Reporting your result (required, do this last)
Write a JSON file at `.ghostrail/result.json` with exactly one of:

- `{"status":"done","summary":"<what changed and why>","testPlan":"<how to check it by hand>","type":"docs"}`
- `{"status":"blocked","questions":"<a real product/design decision you need>"}`
- `{"status":"failed","error":"<why>"}`
- `{"status":"noop","reason":"<why nothing needed changing>"}`

Use `"type": "docs"` for research log refreshes.

`summary` and `testPlan` are rendered into the pull request body under headings
the factory supplies, so do not add headings of your own.
<!-- /ghostrail:managed -->

- **`summary`**: one or two sentences on what changed in this weekly pass, then
  markdown bullets listing the top findings and recommended follow-ups.
- **`testPlan`**: concrete verification steps (checking the new dated entry in
  `docs/factory-research.md`, confirming zero em dashes or workflow edits, and
  confirming `pnpm lint`, `pnpm typecheck`, and `pnpm build` pass).

The factory then runs the CI gate and, if it passes, opens a pull request for a
human to review and merge.

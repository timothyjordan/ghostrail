# Cutover: retire the four bespoke factories

Ghostrail replaces the hand-copied loop in `echotime`, `tjwrite`, `script-kitty`,
and `research` with one config-driven CLI. The mapping is direct.

| Bespoke factory | Ghostrail equivalent |
|---|---|
| `factory/bin/factory run` / `tick` | `ghostrail run` |
| `factory/bin/factory respond` | `ghostrail respond` |
| `factory/bin/factory board` | `ghostrail board` |
| `factory/lib/linear.sh` | the Linear source adapter |
| `factory/lib/git.sh` + `comments.sh` | the git publisher + respond pass (folds PR *and* Linear issue comments) |
| `factory/lib/gates.sh` | the `[gate]` command list |
| `factory/lib/iterations.sh` + status board | the run store + board |
| `factory/prompts/*.md` | your `prompts/*.md`, referenced from `[agent]`/`[triage]` |
| `factory/lib/triage.sh` (split large issues) | `ghostrail triage` + `[triage]` (the agent writes a plan; ghostrail creates the sub-issues) |
| `FACTORY_*` env vars | the `[guardrails]` block |
| `draft-queue.sh` (tjwrite/research) | content mode: empty `[gate]`, `output.draft = true` |

## Steps per repo

1. Run `ghostrail init code` (code repos) or `ghostrail init content`
   (content repos) in the repo. This scaffolds `ghostrail.toml` and the full
   prompt set (`prompts/resolve-issue.md`, `respond.md`, `triage.md`) without
   clobbering anything that already exists (use `--force` to overwrite). Then
   adjust `source.team` (and optional `source.project`), the `eligible` filter,
   and `gate.commands` (mirror that repo's CI, in order).
2. Edit the scaffolded prompts to add repo specifics (stack, conventions), rather
   than hand-authoring them. They already emit the `.ghostrail/result.json` the
   factory expects.
3. For content repos, put the shared references (voice, formats, strategy, rules)
   in your global store (`~/.config/ghostrail/artifacts/`) once, and list them in
   `[artifacts]`. They then apply across every content factory without copying.
4. Verify parity: run `ghostrail run` on a labeled test issue and confirm the PR
   matches what the bespoke factory produced. Watch it with `ghostrail board`.
5. Delete the repo's `factory/` (or `scripts/draft-queue.sh`) and its host cron;
   replace the cron with one that runs `ghostrail run` / `ghostrail respond` /
   `ghostrail triage` (or a single `ghostrail watch`).

## Eligibility: labels vs a bot user

The `[source].eligible` filter is cumulative (team + project + state + label +
assignee all AND together). Two ways to mark work for the factory:

- **A label** (`assignee = "unassigned"`, `label = "factory"`): the classic
  approach. Simple, but the label plus a team-only scope is shared across repos,
  so two factories on the same team can see each other's issues.
- **A bot user** (`assignee = "me"`): create a dedicated Linear user, give the
  factory *its* API key, and enqueue work by assigning issues to it. Each repo's
  bot is a distinct user, so queues never collide, and the audit trail reads as
  the bot. This is the recommended model. Set a `project` too to scope tighter.

### Epics and dependencies

An issue does not have to carry the label itself: if its *parent* issue does
(an epic tagged for the factory), each of the epic's sub-issues becomes
eligible on its own, in the order their `blocks` relations allow — exactly the
sub-issues and dependency links `ghostrail triage` creates when it splits a
large issue. The epic itself is never run directly once it has children.

A sub-issue blocked by another sub-issue of the same epic just waits for its
turn. A sub-issue blocked by something outside the factory's scope (not
tagged, and not under a tagged epic) is not run blind: the factory claims it,
comments naming the blocker, and reassigns it to a human, the same way a
`blocked` agent outcome is routed.

On a blocked outcome the factory hands the issue back to whoever held it just
before the bot (from Linear's issue history) and leaves it there; it does not
re-queue it.

## Running fully ephemeral (no local checkout)

By default the factory operates on a local `--repo`. To run without keeping a
persisted checkout, set a clone source and each tick clones the repo fresh, works
on a throwaway copy, and tears it down. Nothing lingers between runs.

```toml
[factory]
source = "https://github.com/timothyjordan/echotime.git"   # or "git@github.com:..."

[backend]
kind  = "container"                 # a clean, disposable container per item
image = "ghostrail-factory:local"   # the toolchain image (below)
```

Pair this with the `container` backend and the run is fully isolated: a fresh
clone copied into a fresh container, removed on teardown. The container inherits
nothing from the host, so credentials are forwarded explicitly by name.
`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, and
`LINEAR_API_KEY` forward by default (only the names that are actually set), read
from the environment after the secrets loader has applied them (precedence: repo
`.ghostrail.env` over the global `secrets.env` over the ambient environment). No
secret is baked into the image.

The two agent-auth names pick the billing rail: set `ANTHROPIC_API_KEY` for
metered API usage, or `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) to
bill a Claude Pro/Max subscription. If both are set the API key wins, so unset it
to use the subscription. The agent never runs `--bare`, which is what keeps the
subscription token usable.

The `local-worktree` backend also honors `source`: it clones instead of adding a
worktree, so you still get a disposable copy off a remote without a container.

### The factory image

The agent and the gate run *inside* the workspace, so a container run needs the
toolchain, not a bare shell: node + pnpm (gate), git + gh (publish), and the
Claude CLI (agent). `alpine:3` (the conformance default) has none of these. Build
the factory image once and point `[backend].image` at it:

```bash
ghostrail image build                   # builds ghostrail-factory:local
ghostrail image build --tag mine:v2     # or under your own tag
```

The Dockerfile ships inside the npm package, so this works from an install with
no checkout. From a repo checkout, `scripts/build-factory-image.sh` does the
same thing and is what CI uses.

Then `git push` runs from inside the container against the clone's real `origin`,
and `gh pr create` runs on the host but targets the repo explicitly with
`--repo owner/repo` (derived from `source`, or the local `origin`), so the PR
opens even with no local checkout.

No token goes in the `source` URL. The private-repo clone authenticates with a
per-run git credential helper that reads `GH_TOKEN`/`GITHUB_TOKEN` from the
environment, so `origin` stays a clean URL; the in-container push then uses the
image's baked `gh` credential helper against the forwarded `GH_TOKEN`. Use a plain
`https://github.com/owner/repo.git` as `source`.

A composed ghostrail Claude profile (see `ghostrail claude-setup`) now works on
the container path too: it is copied into the container at provision, outside the
repo directory so it can never be committed, and the agent points `HOME` at it
there. One limit remains: a live end-to-end container run needs a machine with the
image built and real credentials. `local-worktree` remains the zero-setup default.

## The self-improvement loop

`research/scripts/improve.sh` (the only learning loop of the four) is not part of
this cutover. It becomes the `ghostrail learn` stage in Phase 4; until then, keep
it running as-is in `research`.

# Cutover: retire the four bespoke factories

Ghostrail replaces the hand-copied loop in `echotime`, `tjwrite`, `script-kitty`,
and `research` with one config-driven CLI. The mapping is direct.

| Bespoke factory | Ghostrail equivalent |
|---|---|
| `factory/bin/factory run` / `tick` | `ghostrail run` |
| `factory/bin/factory respond` | `ghostrail respond` |
| `factory/bin/factory board` | `ghostrail board` |
| `factory/lib/linear.sh` | the Linear source adapter |
| `factory/lib/git.sh` + `comments.sh` | the git publisher + respond pass |
| `factory/lib/gates.sh` | the `[gate]` command list |
| `factory/lib/iterations.sh` + status board | the run store + board |
| `factory/prompts/*.md` | your `prompts/*.md`, referenced from `[agent]` |
| `FACTORY_*` env vars | the `[guardrails]` block |
| `draft-queue.sh` (tjwrite/research) | content mode: empty `[gate]`, `output.draft = true` |

## Steps per repo

1. Copy the matching example config from [`examples/`](../examples/) into the
   repo as `ghostrail.toml` and adjust `source.project`, the `eligible` filter,
   and `gate.commands` (mirror that repo's CI, in order).
2. Port the repo's factory prompt(s) into `prompts/` and point `[agent].prompt`
   at them.
3. For content repos, put the shared references (voice, formats, strategy, rules)
   in your global store (`~/.config/ghostrail/artifacts/`) once, and list them in
   `[artifacts]`. They then apply across every content factory without copying.
4. Verify parity: run `ghostrail run` on a labeled test issue and confirm the PR
   matches what the bespoke factory produced. Watch it with `ghostrail board`.
5. Delete the repo's `factory/` (or `scripts/draft-queue.sh`) and its host cron;
   replace the cron with one that runs `ghostrail run` / `ghostrail respond`.

## The self-improvement loop

`research/scripts/improve.sh` (the only learning loop of the four) is not part of
this cutover. It becomes the `ghostrail learn` stage in Phase 4; until then, keep
it running as-is in `research`.

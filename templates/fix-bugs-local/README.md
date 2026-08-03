# fix-bugs-local

A code factory that runs on your own hardware with zero infrastructure. It drains
eligible tracker issues, fixes each in an isolated git worktree, gates the result
against your CI, and opens a pull request. It never merges.

## Setup
1. `ghostrail init fix-bugs-local` in your repo (or copy this folder in).
2. Edit `ghostrail.toml`: set `source.project` to your Linear team key and the
   `eligible` filter, and set `gate.commands` to your CI steps.
3. Export `LINEAR_API_KEY` (a Linear personal API key) and make sure `gh` is
   authenticated for your repo.

## Run
```bash
ghostrail run          # one tick: claim eligible issues, fix, gate, open PRs
ghostrail respond      # fold new human PR comments back into their branches
ghostrail board        # watch runs at http://127.0.0.1:4369/
```

An issue is eligible when it is `Todo`, unassigned, and labeled `factory`
(configurable). The agent only ever writes files; ghostrail does all git, tracker,
and PR work, and stops at a PR you merge.

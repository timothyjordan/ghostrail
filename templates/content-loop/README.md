# content-loop

A content factory: the agent writes a draft file, there is no code gate, and the
PR opens as a draft for you to review. This is the `tjwrite`/`research` shape.

## Setup
1. `ghostrail init content-loop` in your writing repo (or copy this folder in).
2. Edit `ghostrail.toml`: set `source.project`, the `eligible` filter, and the
   `artifacts` list to the shared references you want staged into each run.
3. Put those references in your global store as Markdown, e.g.
   `~/.config/ghostrail/artifacts/voice-and-style-profile.md`. List them with
   `ghostrail artifacts`.
4. Export `LINEAR_API_KEY` and authenticate `gh`.

## Run
```bash
ghostrail run          # draft eligible pieces and open draft PRs
ghostrail board        # watch runs at http://127.0.0.1:4369/
```

The shared artifacts are staged into each run at `.ghostrail/artifacts/` so the
same voice and formats apply across every factory instance, without copying them
into each repo.

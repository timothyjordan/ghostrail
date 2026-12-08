# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Astro static site in `website/`, deploying to Cloudflare Pages. Renders existing repository markdown (`docs/*.md`) in place without forking, and emits agent-readable static endpoints (`.md`, `llms.txt`, `sitemap.md`, `canonical`, `last_updated`). Static hosting confirmed per `TJ-1496` (no backend OAuth broker).

## Users

- **Primary builders:** Solo developers and small engineering teams already running coding agents (such as Claude Code) who want to turn an existing repository into an unattended, guardrail-bound software factory in five minutes via `npx ghostrail install`.
- **Evaluators & team leads:** Open-source adopters and engineering leads evaluating self-hosted agent orchestration, pluggable isolation backends (`local-worktree`, `container-per-run`, Firecracker, E2B, remote), and the human merge gate before adopting Ghostrail on their own repos.

## Product Purpose

Ghostrail is an open-source software factory for coding agents. By dropping one config file (`ghostrail.toml`) and one prompt into a repository, Ghostrail turns that repo into a factory that discovers eligible tracker work, claims it under a global lock, provisions an isolated workspace, runs a sandboxed coding agent that only writes files, gates the change against a mirror of the repo's CI, and opens a pull request. It never merges automatically by default (`auto_merge = false`): a human always owns the merge.

The `ghostrail.dev` website provides:
1. A public landing page leading with the 5-minute quickstart (`npx ghostrail install`), the three core flows (`run`, `respond`, `board` / `watch`), architecture and isolation backend depth, and the opinionated software factory setup roadmap.
2. Rendered documentation straight from `docs/` (`index.md`, `backends.md`, `ticks.md`, `cutover.md`, `cutover-echotime.md`).
3. Public `/privacy` and `/terms` pages (unblocking `TJ-1483`, the Linear agent app listing).
4. First-class agent readability (`llms.txt`, `.md` endpoints, `sitemap.md`, canonical and `last_updated` metadata).

## Positioning

A single CLI and one config file (`ghostrail.toml`) over three clean adapter seams (`[source]`, `[agent]`, `[backend]`) plus a CI `[gate]` and local observability (`ghostrail board`). Local-first and zero-infrastructure by default, with pluggable isolation rungs from `local-worktree` up to `container-per-run`, Firecracker, E2B, and remote sandboxes — and a hard human merge gate. Tagline: *"One light left on, on rails that hold."*

## Operating Context

- Developers run `npx ghostrail install`, `ghostrail init code` (or `content`), `ghostrail run` / `watch` / `start`, `ghostrail respond`, `ghostrail triage`, `ghostrail doctor`, and `ghostrail board` (`http://127.0.0.1:5050/`).
- Works alongside Linear (first-class today), GitHub Issues, and Beads; headless Claude Code today with pluggable agent adapters planned.
- Coding agents themselves fetch `ghostrail.dev/llms.txt` and `.md` endpoints directly when onboarding or customizing a repository.

## Capabilities and Constraints

- **Confirmed shipped capabilities (Phase 0 complete, pre-alpha v0.24.0):** config-driven loop, Linear source adapter, `claude-code` headless agent adapter, `local-worktree` and `container-per-run` isolation backends, CI gate mirror, git publisher, `respond` pass (including `"resolve conflicts and merge"`), `triage` pass, `release` pass, recurring issues (`#daily`, `#weekly`, `#monthly`, `#every-<n><h|d|w>`), `doctor` readiness probe, local run store + `board` + cross-ghostrail dashboard, and `/ghostrail` agent skill installer.
- **Planned / roadmap:** GitHub Issues source adapter (`TJ-1395`), Beads queue (`TJ-1397`), Firecracker / E2B / remote backends (Phase 1), remote + cloud run store and OpenTelemetry (Phase 3), self-improvement loop (`ghostrail learn`, Phase 4), Strands / ACP / PTY agent adapters (Phase 5).
- **Constraints:**
  - Static site only (Cloudflare Pages); no backend server or stored user tokens.
  - Render existing `docs/*.md` in place; never fork docs into a separate drifting copy.
  - Out of scope for v1 site: blog, changelog rendering (`CHANGELOG.md` stays in repo), and anything requiring auth.
  - Do not fabricate testimonials, user counts, enterprise logos, or benchmarks.
  - Pending external blockers tracked in Linear: `TJ-1412` (domain/handle/trademark finalization, `ghostrails.dev` 301) and deciding when the GitHub repo goes public.

## Brand Commitments

- **Name:** Ghostrail (`ghostrail.dev`, npm `ghostrail`).
- **Tagline:** "One light left on, on rails that hold."
- **Binding visual inspiration:** Inspired by the Super Mario Kart Ghost Valley aesthetic (nocturnal haunted wooden trestle over the void, 16-bit pixel-craft energy elevated to crisp modern production quality — original, not a literal copy).
- **Mascot:** A lovable, friendly Boo-inspired ghost who is a **train conductor**.
- **Signature kinetic idea:** An animated train traveling along rails around the web page.
- **Voice:** Plain, direct English; zero filler or buzzwords; no em dashes or spaced hyphens as sentence punctuation.

## Evidence on Hand

- `README.md` and `SPEC.md` (architecture, config reference, quickstart commands)
- `docs/index.md`, `docs/backends.md`, `docs/ticks.md`, `docs/cutover.md`, `docs/cutover-echotime.md`, `docs/llms.txt`
- `ghostrail.example.toml` and `ghostrail.toml` (real dogfooded factory config)
- `package.json` (`v0.24.0`, Apache-2.0 license, Node >= 22)
- **Absences (must not fabricate):** No customer testimonials, no third-party logos, no benchmark numbers, no pricing tiers.

## Product Principles

1. **Five minutes to a running factory:** Lead with `npx ghostrail install` and a real, copyable `ghostrail.toml` loop.
2. **Rails that hold:** Make guardrails, isolation rungs, and the human merge gate unmistakable and concrete.
3. **Single source of truth:** Docs render directly from `docs/` and expose clean `.md` / `llms.txt` surfaces for coding agents.
4. **Playful craft, serious engineering:** The Ghostrail conductor and haunted-trestle world give the brand warmth and memorability without undermining technical credibility.
5. **Local-first honesty:** Pre-alpha status, real shipped vs. roadmap boundaries, and zero-infra defaults are stated plainly.

# AGENTS.md

> Precedence: inside an unattended `ghostrail` factory run, the factory prompt takes precedence over the interactive workflow rules below: do not run `git pull`, create branches, commit, push, open PRs, or wait for human approval; follow the factory prompt and write `result.json` as instructed. In interactive sessions, closer subdirectory `AGENTS.md` files override root rules for their subtree, and direct user instructions in chat override file rules. Keep this root file as a concise Tier 1 map; place deep domain docs and runbooks in `.agents/references/` or `docs/`. Content outside `<!-- reporig:start -->` and `<!-- reporig:end -->` is owned by maintainers.

## This project

**ghostrail**: Open source software factory for coding agents. Config-driven loops, pluggable isolation backends, human merge gate. (Package manager: `pnpm`)

| Action | Command |
|---|---|
| Install | `pnpm install` |
| Build | `pnpm build` |
| Lint | `pnpm lint` |
| Typecheck | `pnpm typecheck` |
| Unit tests | `pnpm test:unit` |
| E2E tests | `pnpm test:e2e` |

## Context map

- **Architecture spec:** `SPEC.md`
- **Feature specs:** `specs/` (`specs/<slug>.spec.md`, used by factory prompts and test oracles)
- **Implementation plans:** `docs/superpowers/plans/`
- **Backends:** `docs/backends.md`
- **Setup:** `docs/setup.md`
- **Index:** `docs/index.md`
- **Ticks:** `docs/ticks.md`
- **Factory research:** `docs/factory-research.md`

## Repo boundaries

- Protected or generated paths: none listed yet (document generated, vendor, or migration directories here).

## Harness Terms of Service

- Before designing or adding features that affect how `ghostrail` invokes, authenticates, scales, or orchestrates coding agents, check the current Terms of Service and acceptable use policies of every supported harness (Claude Code, Antigravity, Codex, Muse, and any new connector) to confirm the behavior is permitted.
- Keep all connectors on official, unmodified runtimes and supported interfaces (such as headless CLI modes and documented auth paths). Never extract or proxy OAuth or subscription credentials outside the official runtime, repurpose an agent harness as a raw model proxy for an external loop, or add account sharing, pooling, or rotation features.
- Record any relevant TOS constraints or operator guardrails in the feature spec (`specs/<slug>.spec.md`) before implementation.

<!-- reporig:start -->
<!-- Managed by /reporig (.agents/reporig.json). Edit outside this fence or run /reporig to reconfigure. -->

## Workflow rules

1. **Sync first:** Check `git status` and pull the latest default branch from origin before starting new work.

2. **Branching:** Create a focused feature branch from the default branch before editing code; never commit directly to `main`.

3. **Intent and planning:** Write and get user approval on a spec and implementation plan in `specs/` and `docs/superpowers/plans/` before non-trivial code changes.

4. **Verification oracle:** Verify against written specs as a black-box oracle rather than mirroring implementation details. Cover user-facing UI flows with Playwright E2E tests (see `.agents/references/playwright-e2e.md`).

5. **Pre-commit checks:** Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e` and confirm green output before committing.

6. **Commit and push cadence:** Commit atomically after each completed plan task; push the feature branch once all planned tasks and local checks pass.

7. **PR and merge gate:** Push feature branch when automated checks pass, open a PR, monitor CI and roborev, fix any issues that come up, and provide verification and testing steps once CI and roborev are green. Never merge without explicit user approval. Confirm GitHub Actions checks pass.

8. **Issue tracking:** Track all work in Linear (project: `ghostrail`) through `Todo` -> `In Progress` -> `In Review` -> `Done`. Reference exact issue IDs in commits and PRs only when directly addressed.

## Autonomy boundaries

- **Always (autonomous):** Run local read-only repo inspection, linters, typechecks, and test suites.
- **Ask first (human gate):**
  1. Install new third-party dependencies.
  2. Edit applied database migrations or public API contracts.
  3. Modify CI/CD workflows or deployment configurations.
  4. Modify any sibling or external repository.
- **Never (hard stops):**
  1. Commit, print, or expose `.env` files, API keys, tokens, or secrets.
  2. Hand-edit lockfiles or generated directories instead of running the package manager or generator.
  3. Delete or weaken failing spec tests to force a green build without user triage.
  4. Commit directly to `main` or force-push shared branches.

## Tooling & references

- **SDLC providers:** Source: GitHub (`gh` CLI or GitHub MCP). Issues: Linear (project: `ghostrail`). CI: GitHub Actions.
- **Vendored skills:** Load repository skills from `.agents/skills/` (linked at `.claude/skills/`; run `/reporig` to reconfigure workflows or update vendored packs).
- **Workflow spine:** Follow `obra/superpowers` skills in `.agents/skills/` across discovery, planning, implementation, and review.
- **Playwright E2E:** Follow `.agents/references/playwright-e2e.md` for selector, fixture, and browser test conventions.
- **Craft and domain packs:** Apply `cloudflare/security-audit-skill`, `blader/humanizer`, `pbakaus/impeccable`, `emilkowalski/skills`, `addyosmani/web-quality-skills` (and 3 more in `.agents/reporig.json`) from `.agents/skills/`.
- **Linear CLI fallback:** Prefer the connected Linear MCP server; when unavailable in remote sessions, read and follow `.agents/references/linear-cli-shim.md` to bootstrap `.agents/references/linear-cli.mjs` (never hardcode keys).

## Writing style

- Use plain, direct English in specs, code comments, commit messages, PR descriptions, and documentation; avoid filler and buzzwords.
- Never use em dashes or spaced hyphens as sentence punctuation; use commas, colons, parentheses, or separate sentences instead.
<!-- reporig:end -->

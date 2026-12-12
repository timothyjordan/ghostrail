# Spec: ghostrail.dev Website & Brand (`TJ-1496`)

## Goal

Ship the public `ghostrail.dev` website and visual brand identity as a static Astro site under `website/`, deployed to Cloudflare Workers Static Assets via `website/wrangler.jsonc`.

## Requirements

### 1. Visual World & Brand ("Perimeter Trestle Express")
- Midnight indigo nocturnal palette (`#0B1026` sky, `#171216` / `#261D18` dark timber panels, `#F5B841` warm lantern amber, `#F4F1EA` bone-white text, `#9FB0D1` mist secondary text).
- Lovable Ghost Conductor mascot (plump smiling ghost in navy-and-brass `G` cap with warm amber railway lantern) integrated into the hero train, brand mark, and documentation touchpoints.
- Animated steam train driven by the Ghost Conductor continuously looping around the perimeter wooden railroad trestle track of the hero section (smooth CSS/SVG `offset-path` motion with `prefers-reduced-motion` pause/static fallback and an interactive pause/play toggle).
- Self-hosted typography (`Bricolage Grotesque`, `Onest`, `JetBrains Mono`) and themed browser surfaces (selection, scrollbar, focus rings, tabular numerals).

### 2. Landing Page (`/`)
- Top navigation: Ghostrail mark + wordmark, `Docs`, `Backends`, `Roadmap`, `GitHub`, and `v0.24.0` version badge.
- Hero (first viewport): headline *"One light left on, on rails that hold."*, concise category subcopy, one-click copyable `npx ghostrail install` command bar with visual confirmation state, and secondary `Read the Docs` CTA.
- 6-Stage Loop Rail: `Discover -> Claim -> Isolate -> Run -> Gate -> Open PR` with explicit `AUTO_MERGE: OFF` / human merge gate emphasis and interactive stage inspection.
- Three Core Flows: `ghostrail run`, `ghostrail respond` (including `"resolve conflicts and merge"`), and `ghostrail board` (`http://127.0.0.1:5050/`).
- Real `ghostrail.toml` configuration explorer (switchable between `code` and `content` factory examples) paired with the pluggable isolation backend rungs (`local-worktree`, `container-per-run`, Firecracker, E2B, remote) clearly distinguishing shipped Phase 0 vs. planned Phase 1+.
- Opinionated Software Factory Setup Roadmap (`init` -> `doctor` -> `watch` -> `board` -> Phase 1–5 roadmap).
- Footer: links to `/docs`, `/privacy`, `/terms`, `/llms.txt`, `/sitemap.md`, GitHub, and Apache-2.0 license notice.

### 3. Rendered Docs from `docs/` (Single Source of Truth)
- Render existing repository markdown directly from `../docs/` at build time without duplicating files:
  - `/docs` (from `docs/index.md`)
  - `/docs/setup` (from `docs/setup.md`)
  - `/docs/config` (from `docs/config.md`)
  - `/docs/ticks` (from `docs/ticks.md`)
  - `/docs/backends` (from `docs/backends.md`)
  - `/docs/board` (from `docs/board.md`)
  - `/docs/privacy` (from `docs/privacy.md`)
- Consistent docs sidebar navigation, on-page table of contents, canonical URLs, `last_updated` metadata, and direct link to raw `.md` source for every doc page.

### 4. Legal & Agent-Readable Endpoints (Unblocks `TJ-1483`)
- `/privacy` and `/terms` public pages (honest local-first / static-site / zero-token-storage policy).
- Agent-readable static endpoints in the built output (`website/dist/`):
  - `/llms.txt` (sourced directly from `docs/llms.txt`)
  - `/sitemap.md` (auto-generated markdown index of all pages and `.md` endpoints)
  - `/index.md`, `/setup.md`, `/config.md`, `/ticks.md`, `/backends.md`, `/board.md`, `/privacy.md`, `/SPEC.md` (raw markdown served directly alongside HTML)
  - `<link rel="canonical">`, `<meta name="last-updated">`, and `<link rel="alternate" type="text/markdown">` on every content page (the 404 page is `noindex` and omits canonical and markdown alternate links).

### 5. Cloudflare Workers Static Assets Readiness
- Pure static output (`output: 'static'`) deployed via `website/wrangler.jsonc` (`assets.directory = "./dist"`, `html_handling = "auto-trailing-slash"`, `not_found_handling = "404-page"`).
- `website/src/pages/404.astro` builds `website/dist/404.html` for unknown paths, and `website/public/_headers` sets `text/markdown; charset=utf-8` for `.md` endpoints and `text/plain; charset=utf-8` for `llms.txt`.
- Cross-domain redirects (`ghostrails.dev`, `www.ghostrails.dev`, and `www.ghostrail.dev` 301s to `ghostrail.dev`) are handled by a Cloudflare Zone Redirect Rule rather than `_redirects` (Workers Static Assets `_redirects` only permits relative paths).
- Zero backend server required (records the static decision for `TJ-1496` and `TJ-1483`).

### 6. Verification Oracle
- `pnpm --dir website build` succeeds cleanly with all HTML and agent-readable `.md` / `llms.txt` / `sitemap.md` endpoints emitted in `website/dist/`.
- Playwright E2E tests verify landing page rendering, copy-command interaction, animated train presence & reduced-motion support, docs rendering from `docs/`, `/privacy`, `/terms`, and `.md` / `llms.txt` / `sitemap.md` responses.
- Root repo checks (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`) remain green.
- Impeccable detector (`impeccable detect --json`) and visual inspection across desktop (`1440x900`) and mobile (`390x844`) pass cleanly, and `DESIGN.md` + `.impeccable/design.json` are documented at finish.

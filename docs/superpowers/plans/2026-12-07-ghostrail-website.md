# Implementation Plan: ghostrail.dev Brand & Website (`TJ-1496`)

1. **Register Direction Contract & Assets**
   - Register the surface brief with `impeccable surface-brief write`.
   - Copy approved Ghost Conductor mascot & generate clean side-profile locomotive sprite into `website/public/images/` and embed provenance prompts with `impeccable embed-prompt`.
   - Fetch self-hosted fonts (`Bricolage Grotesque`, `Onest`, `JetBrains Mono`) into `website/public/fonts/` via `impeccable font-fetch`.

2. **Scaffold Astro Static Site in `website/`**
   - Create `website/package.json` (`astro`, `marked`, `shiki` or Astro's built-in markdown rendering), `website/astro.config.mjs` (`site: 'https://ghostrail.dev'`, `output: 'static'`), and `website/tsconfig.json`.
   - Ensure root `biome.json` / `tsconfig.json` / `package.json` stay clean and unaffected (ignore `website/dist` and `website/.astro` in `.gitignore` and `biome.json` as needed).

3. **Build Design Tokens, Global Styles & Perimeter Trestle Train Component**
   - Author `website/src/styles/tokens.css` and `website/src/styles/global.css` (midnight indigo palette, dark-timber surfaces, warm lantern amber, themed browser surfaces, responsive layout).
   - Build `website/src/components/PerimeterTrestle.astro`: continuous SVG wooden railroad trestle wrapping the hero perimeter, jagged pine horizon silhouette, drifting mist, and the animated Ghost Conductor steam locomotive traveling along the SVG `offset-path` with lantern headlight beam, drifting spark particles, and an accessible pause/play motion toggle + `prefers-reduced-motion` support.
   - Build `website/src/components/Header.astro` and `website/src/components/Footer.astro` with Ghostrail ghost conductor mark and links.

4. **Build Landing Page (`website/src/pages/index.astro`)**
   - Hero with Perimeter Trestle Express, copyable `npx ghostrail install` command bar, and `Read the Docs` CTA.
   - Interactive 6-Stage Loop Rail (`Discover -> Claim -> Isolate -> Run -> Gate -> Open PR`) with `AUTO_MERGE: OFF` badge and stage detail readout.
   - Three Core Flows (`ghostrail run`, `ghostrail respond`, `ghostrail board`) in timber-and-brass station panels.
   - Interactive `ghostrail.toml` explorer (`code` vs `content` template tabs) alongside isolation backend rungs (`local-worktree`, `container-per-run`, Firecracker, E2B, remote).
   - Opinionated Software Factory Setup Roadmap (`init` -> `doctor` -> `watch` -> `board` + Phase 1–5 roadmap).

5. **Build Rendered Docs, Legal Pages, and Agent-Readable Endpoints**
   - Create `website/src/lib/docs.ts` to load `../docs/*.md` and `../SPEC.md` directly from the repo (single source of truth), compute `last_updated`, extract headings for TOC, and rewrite relative `.md` links to `/docs/<slug>`.
   - Create `website/src/layouts/DocsLayout.astro` and `website/src/pages/docs/[...slug].astro` rendering `index.md`, `backends.md`, `ticks.md`, `cutover.md`, and `cutover-echotime.md`.
   - Create `website/src/pages/privacy.astro` and `website/src/pages/terms.astro`.
   - Create static endpoint routes in `website/src/pages/` for `llms.txt.ts`, `sitemap.md.ts`, `index.md.ts`, `backends.md.ts`, `ticks.md.ts`, `cutover.md.ts`, `cutover-echotime.md.ts`, and `SPEC.md.ts`.
   - Add `website/wrangler.jsonc` (Cloudflare Workers Static Assets), `website/src/pages/404.astro` (emitting `dist/404.html`), and `website/public/_headers`; configure apex/`www` 301s in a Cloudflare Zone Redirect Rule.

6. **Verify, Review, Document, and Preview**
   - Run `pnpm --dir website build` and verify all HTML + `.md` / `llms.txt` / `sitemap.md` outputs.
   - Add Playwright E2E tests in `e2e/website.spec.ts` and run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:e2e`.
   - Run `impeccable first-viewport` and `impeccable detect --json`, fix any findings, write `DESIGN.md` and `.impeccable/design.json`, and bundle a self-contained side-pane preview artifact via `agy-bundle-html` so the user can interact with the live site right in Antigravity.

# Ghostrail.dev Dashboard Style & Unified `ghostrail dashboard` CLI Implementation Plan

> **For agentic workers:** Follow task-by-task with TDD, atomic commits per task, and full verification (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`) before pushing.

**Goal:** Apply the `ghostrail.dev` *Lantern Signal Station* visual design system (including offline bundled `.woff2` fonts, `GhostMark` SVG, inline favicon, and timber/brass departure-board styling) across the local dashboard, review, and single-repo board pages, and unify the CLI under `ghostrail dashboard` (fleet default, `-C/--repo` for single repo) while keeping `ghostrail board` as a hidden alias.

**Architecture:** Extract a shared `src/ui/` theme layer (`fonts.ts` reading bundled Latin `.woff2` files from `assets/fonts/` into cached `@font-face` data URIs, plus `theme.ts` providing exact `DESIGN.md` CSS tokens, base styles, `GhostMark` SVG, favicon data URI, and departure-bar/table/detail/button primitives). Consume that shared theme in `src/dashboard/page.ts`, `src/dashboard/review-page.ts`, and `src/board/page.ts` without adding new HTTP routes or breaking any DOM/script contracts. Route `ghostrail dashboard -C <path>` to single-repo mode in `src/cli/commands.ts` and hide `board` from the top-level `COMMANDS` list while preserving it as an alias in `src/cli.ts`.

**Tech Stack:** TypeScript, Node 22, Vitest, fast-check, Playwright, Biome.

**Spec:** `specs/dashboard-ghostrail-style.spec.md`
**Linear Issue:** `TJ-2301`

## Global Constraints

- Zero new runtime npm dependencies in `package.json`.
- Zero external network requests from any local dashboard page (all fonts, SVG marks, and favicons are self-hosted/inline).
- Zero changes to `parseRoute` or `parseDashboardRoute` (keep existing route property tests 100% green).
- Preserve all existing DOM IDs, class hooks (`div.gr`, `.twirl`, `.twirl.open`, `.detail-cell`, `.ver`, `#running`, `#stats`, `#rows`, `#heading`, `#pos`, `#prev`, `#next`, `#body`), accessibility labels, `STABILITY_NOTICE`, and `target="_blank" rel="noopener noreferrer"` link contracts.
- Plain, direct English with no em dashes or spaced hyphens as sentence punctuation.

---

### Task 1: Bundle offline `.woff2` fonts and create shared `src/ui/` theme module

**Files:**
- Copy into package:
  - `assets/fonts/bricolage-grotesque-latin.woff2` (from `website/public/fonts/`)
  - `assets/fonts/onest-latin.woff2` (from `website/public/fonts/`)
  - `assets/fonts/jetbrains-mono-latin.woff2` (from `website/public/fonts/`)
- Modify: `package.json` (add `"assets"` to `"files"`)
- Create: `src/ui/fonts.ts`
- Create: `src/ui/theme.ts`
- Create: `test/ui/theme.test.ts`

**Interfaces:**
- `src/ui/fonts.ts`:
  - `export const FONT_FACE_CSS: string` (loads the 3 Latin `.woff2` files from `../../assets/fonts/` relative to `import.meta.url` and renders `@font-face` rules with `data:font/woff2;base64,...`)
- `src/ui/theme.ts`:
  - `export const FAVICON_DATA_URI: string` (inline SVG data URI matching `website/public/favicon.svg`)
  - `export function renderGhostMarkSvg(size?: number): string` (inline SVG matching `website/src/components/GhostMark.astro`)
  - `export const SHARED_THEME_CSS: string` (`FONT_FACE_CSS` + `DESIGN.md` `:root` tokens, dark nocturnal sky canvas, scrollbar/selection/focus-visible styling, `.departure-bar`, `.dep-brand`, `.ver` / version pill, timetable table styles, semantic state colors, `.twirl`, `.detail-cell`, `.subtable`, action buttons, footer notice, and `prefers-reduced-motion` rules)

- [ ] **Step 1: Copy the 3 Latin `.woff2` fonts into `assets/fonts/` and add `"assets"` to `package.json` `files`.**
- [ ] **Step 2: Write failing unit tests in `test/ui/theme.test.ts`** verifying:
  - All 3 font families (`Bricolage Grotesque`, `Onest`, `JetBrains Mono`) emit non-empty `data:font/woff2;base64,` `@font-face` rules with zero `http://` or `https://` URLs.
  - `SHARED_THEME_CSS` defines the core `DESIGN.md` tokens (`--bg-sky: #0b1026`, `--bg-timber: #1b1512`, `--lantern: #f5b841`, `--signal-green: #4ade80`, `--signal-rose: #f87171`).
  - `FAVICON_DATA_URI` is a valid `data:image/svg+xml,` URI and `renderGhostMarkSvg()` renders an `aria-hidden="true"` `<svg>`.
- [ ] **Step 3: Implement `src/ui/fonts.ts` and `src/ui/theme.ts`.**
- [ ] **Step 4: Run `pnpm vitest run test/ui/theme.test.ts` and confirm green.**
- [ ] **Step 5: Commit atomically.**

---

### Task 2: Style `src/board/page.ts` (single-repo view) with the shared `ghostrail.dev` theme

**Files:**
- Modify: `src/board/page.ts`
- Modify: `test/board/page.test.ts` (add assertions for favicon, GhostMark, theme tokens, zero external URLs)

- [ ] **Step 1: Update `src/board/page.ts`** to use `FAVICON_DATA_URI`, `SHARED_THEME_CSS`, `renderGhostMarkSvg(30)`, and `VERSION`:
  - Timber-framed `.departure-bar` header with GhostMark + `<h1>ghostrail board</h1>`, version pill, and right-aligned `running` checkbox styled as a brass/timber control (preserving `<label class="toggle"><input type="checkbox" id="running" /> running</label>`).
  - Timber-and-slate `.stats` deck cards (preserving `<div class="stat"><b>...</b>...</div>` exact text for E2E).
  - Railway timetable table wrapper with crisp responsive overflow, semantic state colors, styled `.twirl`, `.fix-ci`, `.detail-cell`, and grounded `footer.notice`.
  - Ensure zero new `<a>` elements without `target="_blank" rel="noopener noreferrer"`.
- [ ] **Step 2: Add unit tests in `test/board/page.test.ts`** verifying the styled markup, bundled fonts, and preserved script behavior.
- [ ] **Step 3: Run `pnpm vitest run test/board/` and confirm green.**
- [ ] **Step 4: Commit atomically.**

---

### Task 3: Style `src/dashboard/page.ts` and `src/dashboard/review-page.ts` with the shared `ghostrail.dev` theme

**Files:**
- Modify: `src/dashboard/page.ts`
- Modify: `src/dashboard/review-page.ts`
- Modify: `test/dashboard/page.test.ts`
- Modify: `test/dashboard/reviewPage.test.ts`

- [ ] **Step 1: Update `src/dashboard/page.ts`** to use `FAVICON_DATA_URI`, `SHARED_THEME_CSS`, and `renderGhostMarkSvg(30)`:
  - Proper `<html lang="en"><head>` with `<meta name="viewport">`, inline favicon, and shared theme + dashboard-specific CSS.
  - Timber-framed `.departure-bar` containing GhostMark and verbatim `<h1>ghostrails <span class="ver">v${VERSION}</span></h1>` (preserving `specs/dashboard-version-label.spec.md` and `test/dashboard/page.test.ts`).
  - Timber-framed `.gr` cards with `.top` header bar, semantic state `.pill` styling (data-state or CSS coloring for `active`/`inactive`/`failed`/`unknown`), rail-slot `.path`, styled `.review` link, `.release-btn`, `table.runs`, `.pager`, and `.log-section` / `.log-panel`.
  - Grounded `footer.notice` carrying `STABILITY_NOTICE`.
- [ ] **Step 2: Update `src/dashboard/review-page.ts`** to use `FAVICON_DATA_URI`, `SHARED_THEME_CSS`, and `renderGhostMarkSvg(30)`:
  - Proper `<html lang="en"><head>` with viewport, inline favicon, and shared theme + review-page CSS.
  - Timber-framed `.departure-bar` with GhostMark, `<h1 id="heading">review</h1>`, and `.back` link styled as a departure-bar navigation button.
  - Styled `#nav` Prev/Next bar with tabular `#pos` counter and timber/slate `.panel` card with styled `.merge-btn`, gate subtable, and detail metadata.
- [ ] **Step 3: Add unit tests in `test/dashboard/page.test.ts` and `test/dashboard/reviewPage.test.ts`** confirming theme tokens, embedded fonts, favicon, and zero regressions.
- [ ] **Step 4: Run `pnpm vitest run test/dashboard/` and confirm green.**
- [ ] **Step 5: Commit atomically.**

---

### Task 4: Unify CLI under `ghostrail dashboard` with `-C/--repo` and hidden `board` alias

**Files:**
- Modify: `src/cli/commands.ts`
- Modify: `src/cli.ts`
- Modify: `src/commands/help.ts`
- Modify: `docs/board.md`
- Modify: `README.md`
- Modify: `docs/index.md`
- Modify: `test/cli/cli-wiring.test.ts`
- Modify: `test/cli/board-port-and-help.test.ts`

- [ ] **Step 1: Write failing unit tests** in `test/cli/cli-wiring.test.ts` and `test/cli/board-port-and-help.test.ts`:
  - `ghostrail dashboard -C <repo>` / `ghostrail dashboard --repo <repo>` runs single-repo mode (loading repo `.ghostrail.env`, honoring `--bind`/`--port`/`--token`/`--no-token`, defaulting to port `5051`).
  - `ghostrail --help` lists `dashboard` and hides `board`.
  - `ghostrail help board` and `ghostrail board --help` print the `dashboard` topic page without starting a server.
  - `ghostrail board` still works as a hidden alias (preserving existing `cmdBoard` behavior).
- [ ] **Step 2: Implement the CLI unification:**
  - In `src/cli/commands.ts`: add `repoExplicit` tracking to `parseBoardFlags` (or detect `-C`/`--repo`), extract shared single-repo server runner used by both `cmdBoard` (default port `5050`, label `"board"`) and `cmdDashboard` when `-C`/`--repo` is passed (default port `5051`, label `"dashboard"`).
  - In `src/commands/help.ts`: remove `"board"` from `COMMANDS`; update `"dashboard"` summary/detail/options to document fleet default, `-C, --repo <path>` single-repo mode, and the hidden `ghostrail board` alias.
  - In `src/cli.ts`: map `"board"` to `"dashboard"` for `help board` and `board --help`/`-h` while keeping `if (first === "board") return cmdBoard(rest, streams, env, cwd);` and passing `env, undefined, cwd` to `cmdDashboard` when appropriate.
  - Update `docs/board.md`, `README.md`, and `docs/index.md` to reflect `ghostrail dashboard` as canonical with `ghostrail board` as a compatibility alias (keeping `docs/board.md` filename and heading compatible with `e2e/website.spec.ts`).
- [ ] **Step 3: Run `pnpm vitest run test/cli/ test/commands/` and confirm green.**
- [ ] **Step 4: Commit atomically.**

---

### Task 5: End-to-end verification, Playwright visual theme checks, and side-pane preview

**Files:**
- Modify: `e2e/board-detail.spec.ts` (add assertions verifying dark ghostrail.dev palette, bundled web fonts loaded, inline GhostMark SVG, and zero failed requests)
- Modify: `e2e/dashboard-state.spec.ts` (add assertions verifying dark ghostrail.dev palette, bundled web fonts loaded, inline GhostMark SVG, and zero failed requests)

- [ ] **Step 1: Add Playwright visual/theme verification assertions** to `e2e/board-detail.spec.ts` and `e2e/dashboard-state.spec.ts` (checking computed `background-color` is `#0b1026`, `document.fonts` loaded `Bricolage Grotesque` / `Onest` / `JetBrains Mono`, GhostMark SVG is visible, and zero failed network requests).
- [ ] **Step 2: Run full pre-commit verification suite:**
  - `pnpm lint`
  - `pnpm typecheck`
  - `pnpm test:unit`
  - `pnpm test:e2e`
- [ ] **Step 3: Generate a self-contained side-pane preview artifact** (per `dev-server-preview` rule in this remote Antigravity VM) showing the styled dashboard, single-repo board, and review pages populated with realistic fixture data so the user can visually inspect and interact with all three views right inside Antigravity.
- [ ] **Step 4: Commit, push branch, open PR referencing `TJ-2301`, monitor CI and roborev, and move `TJ-2301` to `In Review`.**

# Spec: Ghostrail.dev dashboard style and unified `ghostrail dashboard` CLI (TJ-2301)

Source of intent: TJ-2301. Written before the implementation. Nothing in this
document is derived from reading implementation details that have not yet been
written; it defines the observable contract the implementation must satisfy.

## Problem

1. The local web views Ghostrail serves (`src/dashboard/page.ts`,
   `src/dashboard/review-page.ts`, and `src/board/page.ts`) still render with
   bare `system-ui` browser defaults, while `ghostrail.dev` uses the established
   *Lantern Signal Station* visual system documented in `DESIGN.md` and
   `website/src/styles/tokens.css`.
2. Users have to choose between two overlapping local web commands:
   `ghostrail board` (single repo, port `5050`) and `ghostrail dashboard`
   (cross-ghostrail fleet, port `5051`, started by `ghostrail start`). Splitting
   the UI across two top-level commands created mental-model friction and
   feature drift between them.

## Part 1: Shared `ghostrail.dev` visual theme

### Design system alignment (`DESIGN.md`)

All three local HTML surfaces (the cross-ghostrail dashboard, the review page,
and the single-repo board view) share a single theme module under `src/ui/` that
applies the `ghostrail.dev` *Lantern Signal Station* design system:

- **Palette:** Dark-only (`color-scheme: dark`) using the exact `ghostrail.dev`
  CSS custom properties (`--bg-void: #070b19`, `--bg-sky: #0b1026`,
  `--bg-sky-mid: #131b3a`, `--bg-timber: #1b1512`,
  `--bg-timber-elevated: #261d18`, `--bg-rail-slot: #10162c`,
  `--border-timber: #3e2f26`, `--border-brass: #8a6632`,
  `--lantern: #f5b841`, `--lantern-bright: #ffd470`, `--lantern-dim: #c48b22`,
  `--lantern-ink: #1a1208`, `--ink-primary: #f4f1ea`,
  `--ink-secondary: #b5c2df`, `--ink-muted: #8493b5`,
  `--signal-green: #4ade80`, `--signal-rose: #f87171`,
  `--signal-blue: #7dd3fc`).
- **Offline self-hosted typography:** Bundle the three Latin variable `.woff2`
  font files from `website/public/fonts/` (`bricolage-grotesque-latin.woff2`,
  `onest-latin.woff2`, `jetbrains-mono-latin.woff2`) inside the published npm
  package (`assets/fonts/`) and embed them as inline `@font-face`
  `data:font/woff2;base64,...` rules in the shared stylesheet.
  - Display headings use `Bricolage Grotesque` with tight tracking
    (`-0.025em`).
  - Body text uses `Onest`.
  - Run IDs, version pills, paths, gate marks, timestamps, logs, and code use
    `JetBrains Mono` with `font-variant-numeric: tabular-nums`.
  - **Zero external network requests:** Neither page loads fonts, scripts, or
    images from any remote origin.
  - **Zero new HTTP routes:** Inlining the `@font-face` data URIs preserves the
    existing route sets of `parseRoute` and `parseDashboardRoute`, works under
    every auth mode (loopback, `?token=`, `x-ghostrail-token`, `--no-token`),
    and keeps single-file HTML responses self-contained.
- **Brand chrome & favicon:**
  - Every page includes an inline SVG data-URI favicon matching
    `website/public/favicon.svg` (the Ghost Conductor mark).
  - Every page opens with a timber-framed railway departure bar
    (`.departure-bar`) displaying the inline `GhostMark` SVG, wordmark/heading,
    and right-aligned status/controls (version pill on the dashboard, `running`
    signal toggle + version pill on the single-repo view, and back-to-dashboard
    navigation on `/review`).
- **Surfaces & components:**
  - Timber-and-slate cards for registered ghostrails (`div.gr`) on the
    dashboard, summary stat cards on the single-repo view, and the run detail
    panel on `/review`.
  - Railway timetable styling for run tables (`table` / `table.runs`) with
    uppercase monospace column headers, subtle row dividers, brass-outlined
    action buttons (`.fix-ci`, `.merge-btn`, `.release-btn`, `.pager button`,
    `.nav button`), and semantic status colors (`done`/`merged`/`responded`/
    `released` in `--signal-green`, `failed`/`ci-failed` in `--signal-rose`,
    `blocked`/`abandoned` in `--lantern`, `in-progress` in `--signal-blue`,
    `noop`/`skipped`/`closed` in `--ink-muted`).
  - Inset `--bg-rail-slot` / `--bg-void` surfaces for expanded detail panels,
    gate output disclosures, and watch logs.
  - Themed scrollbar, amber text selection, `2px solid var(--lantern)` focus
    rings, and `prefers-reduced-motion: reduce` support.
  - Grounded `footer.notice` carrying `STABILITY_NOTICE`.

### Preserved DOM & behavior contracts

Styling must not break any existing DOM, accessibility, security, or script
contract:

- `DASHBOARD_PAGE_HTML` preserves `<h1>ghostrails <span class="ver">v${VERSION}</span></h1>`,
  `div.gr`, `.top`, `.name`, `.pill`, `.path`, `.review`, `.release-btn`,
  `.release-status`, `table.runs` (8 columns: twirl + 7 labeled headers),
  `.twirl` / `.twirl.open` (`aria-expanded`), `.detail-cell`, `.pager`,
  `.log-section`, `.log-panel`, `.countdown`, and `STABILITY_NOTICE`.
- `REVIEW_PAGE_HTML` preserves `.back`, `#heading`, `#sub`, `#nav`, `#prev`,
  `#pos`, `#next`, `#body`, `.panel`, `.title`, `.merge-btn`, `#merge-status`,
  and `target="_blank" rel="noopener noreferrer"` on every external link inside
  `#body`.
- `PAGE_HTML` (single-repo board) preserves `input#running` with accessible
  label `running`, `#stats` (`<div class="stat"><b>...</b>...</div>`),
  `#rows`, adjacent summary/detail `<tr>` siblings, `.twirl` / `.twirl.open`
  rotation transform, `.detail-cell`, `STABILITY_NOTICE`, and
  `target="_blank" rel="noopener noreferrer"` on every `<a href>` on the page.
- All inline `<script>` blocks continue to run cleanly in Node `vm` harnesses
  with minimal DOM stubs, and Playwright sessions produce zero `pageerror` and
  zero `requestfailed` events.

## Part 2: Unified `ghostrail dashboard` CLI with hidden `board` alias

### Canonical command: `ghostrail dashboard`

- **Fleet mode (default, no `-C` / `--repo` flag):** Serves every registered
  ghostrail via `createDashboardServer` on default port `5051` (falling back
  upward unless `--port`/`-p` was given explicitly). Identical to existing
  `ghostrail dashboard` behavior, preserving full compatibility with
  `ghostrail start` and `ghostrail-dashboard.service`.
- **Single-repo mode (`-C <path>` or `--repo <path>` passed explicitly):**
  Serves that single repository's run store via `createBoardServer` (loading
  global `secrets.env` and repo `.ghostrail.env`, wiring repo `GhHost`,
  `fileControl`, and `FileCiFixQueueStore`) on default port `5051` (falling back
  upward unless `--port`/`-p` was given explicitly).

### Backwards-compatible hidden alias: `ghostrail board`

- `ghostrail board [options]` continues to execute `cmdBoard` unchanged
  (single-repo mode defaulting to `cwd` and port `5050`), so existing scripts,
  bookmarks, and tests keep working.
- `board` is removed from `COMMANDS` in `src/commands/help.ts`, so
  `ghostrail --help` and `ghostrail help` present `dashboard` as the single
  canonical web UI command.
- `ghostrail board --help`, `ghostrail board -h`, and `ghostrail help board`
  resolve to the `dashboard` help topic in `src/cli.ts` without starting a
  server, while `renderCommandHelp(name)` remains pure over `COMMANDS`.
- The `dashboard` help topic in `src/commands/help.ts` documents both fleet
  mode and `-C, --repo <path>` single-repo mode, and notes that `ghostrail board`
  remains available as a compatibility alias.
- `"board"` stays in `ALLOWED_COMMANDS` (`src/telemetry/schema.ts`) so legacy
  invocations are still categorized cleanly.

### Documentation alignment

- Update `docs/board.md` (keeping the `/docs/board/` URL and filename intact so
  existing links do not break) to present `ghostrail dashboard` as the unified
  command (fleet by default, `-C <path>` for a single repo) with
  `ghostrail board` documented as a compatibility alias.
- Update `README.md` and `docs/index.md` references where appropriate without
  breaking existing website doc slugs.

## Unaffected

- `parseRoute` (`src/board/server.ts`) and `parseDashboardRoute`
  (`src/dashboard/routes.ts`): unchanged.
- `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`,
  loopback DNS-rebinding checks, CSRF guards, and token authentication on both
  servers: unchanged.
- `ghostrail start`, `ghostrail stop`, `ghostrail status`, and
  `ghostrail-dashboard.service` unit rendering: unchanged.
- `website/` public pages and `/docs/board/` URL slug: unchanged (avoiding
  unrequested website changes and preserving existing website E2E contracts).

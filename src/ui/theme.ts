import { FONT_FACE_CSS } from "./fonts.js";

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">' +
  '<rect width="64" height="64" rx="14" fill="#0B1026"/>' +
  '<path d="M18 50V31C18 22.7 24.3 16 32 16C39.7 16 46 22.7 46 31V50L41 46.5L36.5 50L32 46.5L27.5 50L23 46.5L18 50Z" fill="#F4F1EA"/>' +
  '<path d="M17 20.5C17 14 23.5 10 32 10C40.5 10 47 14 47 20.5L44 23.5H20L17 20.5Z" fill="#1C2952" stroke="#070B19" stroke-width="2"/>' +
  '<path d="M19 22.5H45L47.5 25.5H16.5L19 22.5Z" fill="#131B3A"/>' +
  '<rect x="27" y="13" width="10" height="7" rx="2.5" fill="#F5B841"/>' +
  '<circle cx="26.5" cy="31.5" r="2.6" fill="#0B1026"/>' +
  '<circle cx="37.5" cy="31.5" r="2.6" fill="#0B1026"/>' +
  '<circle cx="25.8" cy="30.6" r="0.9" fill="#FFFFFF"/>' +
  '<circle cx="36.8" cy="30.6" r="0.9" fill="#FFFFFF"/>' +
  '<ellipse cx="22.5" cy="35" rx="2.2" ry="1.3" fill="#F59E9E" opacity="0.7"/>' +
  '<ellipse cx="41.5" cy="35" rx="2.2" ry="1.3" fill="#F59E9E" opacity="0.7"/>' +
  '<path d="M28.5 36.2C29.5 38.2 34.5 38.2 35.5 36.2" stroke="#0B1026" stroke-width="2.2" stroke-linecap="round"/>' +
  "</svg>";

/** Inline SVG data-URI favicon matching `website/public/favicon.svg`. */
export const FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

/**
 * Inline Ghost Conductor emblem matching `website/src/components/GhostMark.astro`.
 * Always marked `aria-hidden="true"` so surrounding headings provide the label.
 */
export function renderGhostMarkSvg(size = 30): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true" class="ghost-mark"><path d="M17 53V31C17 22.2 23.7 15.5 32 15.5C40.3 15.5 47 22.2 47 31V53L41.8 49.2L37 53L32 49.2L27 53L22.2 49.2L17 53Z" fill="#F4F1EA"/><path d="M16 19.5C16 12.8 23 8.5 32 8.5C41 8.5 48 12.8 48 19.5L44.5 23H19.5L16 19.5Z" fill="#1C2952" stroke="#0B1026" stroke-width="2"/><path d="M18.5 22H45.5L48.5 25.2H15.5L18.5 22Z" fill="#0F1733"/><path d="M21 21.5H43" stroke="#F5B841" stroke-width="2.2" stroke-linecap="round"/><rect x="27" y="11.8" width="10" height="7" rx="2.4" fill="#F5B841"/><circle cx="26.2" cy="32.2" r="2.8" fill="#0B1026"/><circle cx="37.8" cy="32.2" r="2.8" fill="#0B1026"/><circle cx="25.3" cy="31.2" r="0.95" fill="#FFFFFF"/><circle cx="36.9" cy="31.2" r="0.95" fill="#FFFFFF"/><ellipse cx="21.8" cy="36" rx="2.4" ry="1.4" fill="#F59E9E" opacity="0.72"/><ellipse cx="42.2" cy="36" rx="2.4" ry="1.4" fill="#F59E9E" opacity="0.72"/><path d="M28.3 37.2C29.6 39.5 34.4 39.5 35.7 37.2" stroke="#0B1026" stroke-width="2.3" stroke-linecap="round"/></svg>`;
}

/**
 * Shared ghostrail.dev Lantern Signal Station stylesheet for all local web
 * surfaces (`ghostrail dashboard`, `/review`, and single-repo `board` mode).
 *
 * Uses exact color tokens and typography from `DESIGN.md` and
 * `website/src/styles/tokens.css`.
 */
export const SHARED_THEME_CSS = `${FONT_FACE_CSS}

:root {
  color-scheme: dark;

  /* Ghost Valley Nocturnal Trestle Palette (DESIGN.md) */
  --bg-void: #070b19;
  --bg-sky: #0b1026;
  --bg-sky-mid: #131b3a;
  --bg-timber: #1b1512;
  --bg-timber-elevated: #261d18;
  --bg-rail-slot: #10162c;

  --border-subtle: rgba(167, 188, 232, 0.14);
  --border-timber: #3e2f26;
  --border-brass: #8a6632;

  --lantern: #f5b841;
  --lantern-bright: #ffd470;
  --lantern-dim: #c48b22;
  --lantern-ink: #1a1208;

  --ink-primary: #f4f1ea;
  --ink-secondary: #b5c2df;
  --ink-muted: #8493b5;

  --signal-green: #4ade80;
  --signal-rose: #f87171;
  --signal-blue: #7dd3fc;

  /* Typography */
  --font-display: "Bricolage Grotesque", system-ui, -apple-system, sans-serif;
  --font-body: "Onest", system-ui, -apple-system, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Layout & elevation */
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 14px;
  --radius-pill: 999px;
  --shadow-lantern: 0 10px 28px -6px rgba(245, 184, 65, 0.28), 0 2px 6px rgba(7, 11, 25, 0.65);
  --shadow-deck: 0 18px 42px -12px rgba(4, 7, 18, 0.72);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  background-color: var(--bg-sky);
  color: var(--ink-primary);
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 1.55;
  color-scheme: dark;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

body {
  margin: 0;
  min-height: 100vh;
  background-color: var(--bg-sky);
  background-image:
    radial-gradient(ellipse 80% 420px at 50% -40px, rgba(19, 27, 58, 0.92), transparent 72%),
    radial-gradient(ellipse 45% 220px at 85% 0%, rgba(245, 184, 65, 0.06), transparent 70%);
  color: var(--ink-primary);
  caret-color: var(--lantern);
}

::selection {
  background-color: rgba(245, 184, 65, 0.28);
  color: var(--ink-primary);
}

::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}

::-webkit-scrollbar-track {
  background: var(--bg-void);
}

::-webkit-scrollbar-thumb {
  background: var(--border-timber);
  border-radius: 5px;
  border: 2px solid var(--bg-void);
}

::-webkit-scrollbar-thumb:hover {
  background: var(--border-brass);
}

:focus-visible {
  outline: 2px solid var(--lantern);
  outline-offset: 2px;
}

a {
  color: var(--lantern-bright);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.22em;
  transition: color 140ms ease;
}

a:hover {
  color: var(--ink-primary);
}

h1,
h2,
h3 {
  font-family: var(--font-display);
  color: var(--ink-primary);
  letter-spacing: -0.025em;
  line-height: 1.15;
  margin-top: 0;
}

code,
pre {
  font-family: var(--font-mono);
}

code {
  font-size: 0.88em;
  background: var(--bg-rail-slot);
  color: var(--lantern-bright);
  padding: 0.12em 0.4em;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
}

/* Main page shell */
.shell {
  width: 100%;
  max-width: 1200px;
  margin: 0 auto;
  padding: clamp(1rem, 2.5vw, 1.75rem) clamp(1rem, 3vw, 2rem) 2.5rem;
}

/* Timber-framed railway departure top bar (matching ghostrail.dev) */
.departure-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.9rem;
  flex-wrap: wrap;
  padding: 0.65rem 1rem;
  margin-bottom: 1.25rem;
  background: linear-gradient(180deg, #2b2019 0%, #1b1410 100%);
  border: 2px solid #574030;
  border-radius: 10px;
  box-shadow: 0 10px 26px rgba(4, 7, 18, 0.7);
}

.dep-brand {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  padding: 0.28rem 0.75rem 0.28rem 0.42rem;
  background: #10162b;
  border: 1px solid #2b3556;
  border-radius: 7px;
  min-width: 0;
}

.dep-brand h1 {
  font-size: 1.2rem;
  font-weight: 800;
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  flex-wrap: wrap;
}

.ghost-mark {
  flex-shrink: 0;
  display: block;
}

.dep-actions {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  flex-wrap: wrap;
  margin-left: auto;
}

.signal-lamp {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--lantern-bright);
  border: 1px solid var(--lantern);
  box-shadow: 0 0 10px rgba(245, 184, 65, 0.85);
  flex-shrink: 0;
}

.ver,
.version-pill {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  font-variant-numeric: tabular-nums;
  padding: 0.2rem 0.58rem;
  border-radius: var(--radius-pill);
  background: rgba(245, 184, 65, 0.14);
  border: 1px solid var(--border-brass);
  color: var(--lantern-bright);
  vertical-align: middle;
}

.sub {
  color: var(--ink-secondary);
  margin: 0 0 1.25rem;
  font-size: 0.93rem;
}

/* Form controls */
input[type="checkbox"] {
  accent-color: var(--lantern);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

input[type="checkbox"]:disabled {
  cursor: default;
}

/* Railway timetable table */
.table-wrap {
  width: 100%;
  overflow-x: auto;
}

table.runs,
table.board-table {
  border-collapse: collapse;
  width: 100%;
  font-size: 0.9rem;
}

table.runs > thead > tr > th,
table.runs > tbody > tr > td,
table.board-table > thead > tr > th,
table.board-table > tbody > tr > td {
  text-align: left;
  padding: 0.55rem 0.7rem;
  border-bottom: 1px solid rgba(167, 188, 232, 0.1);
  vertical-align: top;
}

table.runs > thead > tr > th,
table.board-table > thead > tr > th {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-muted);
  background: rgba(11, 16, 38, 0.55);
  border-bottom: 1px solid var(--border-timber);
  white-space: nowrap;
}

table.runs > tbody > tr:not(.detail-row):hover,
table.board-table > tbody > tr.run-row:hover {
  background: rgba(245, 184, 65, 0.045);
}

table.runs > tbody > tr > td:nth-child(2),
table.runs > tbody > tr > td:nth-child(6),
table.runs > tbody > tr > td:nth-child(7),
table.runs > tbody > tr > td:nth-child(8),
table.board-table > tbody > tr > td:nth-child(2),
table.board-table > tbody > tr > td:nth-child(6),
table.board-table > tbody > tr > td:nth-child(7),
table.board-table > tbody > tr > td:nth-child(8) {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  font-variant-numeric: tabular-nums;
}

table.runs > tbody > tr > td:nth-child(5),
table.board-table > tbody > tr > td:nth-child(5) {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--ink-secondary);
}

/* Semantic state colors */
.state {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
}

.done,
.merged,
.responded,
.released {
  color: var(--signal-green);
}

.failed,
.ci-failed,
.err {
  color: var(--signal-rose);
}

.blocked,
.abandoned {
  color: var(--lantern);
}

.in-progress {
  color: var(--signal-blue);
}

.noop,
.skipped,
.closed,
.muted {
  color: var(--ink-muted);
}

.row-err {
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--signal-rose);
  margin-top: 0.25rem;
  overflow-wrap: anywhere;
  opacity: 0.92;
}

/* Twirl disclosure control */
.twirl {
  appearance: none;
  background: rgba(16, 22, 44, 0.75);
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  color: var(--ink-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 0.72rem;
  width: 24px;
  height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 150ms ease, border-color 140ms ease, color 140ms ease, background-color 140ms ease;
}

.twirl:hover {
  border-color: var(--border-brass);
  color: var(--lantern-bright);
  background: var(--bg-timber-elevated);
}

.twirl.open {
  transform: rotate(90deg);
  border-color: var(--border-brass);
  color: var(--lantern-bright);
}

/* Action buttons (brass & timber station controls) */
.fix-ci,
.merge-btn,
.release-btn,
.pager button,
.nav button {
  appearance: none;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--lantern-bright);
  background: rgba(245, 184, 65, 0.11);
  border: 1px solid var(--border-brass);
  border-radius: 6px;
  padding: 0.3rem 0.68rem;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 100ms ease;
}

.fix-ci {
  font-size: 0.72rem;
  margin-left: 0.45rem;
  padding: 0.12rem 0.48rem;
  color: var(--signal-rose);
  background: rgba(248, 113, 113, 0.12);
  border-color: rgba(248, 113, 113, 0.42);
}

.fix-ci:hover:not(:disabled) {
  background: rgba(248, 113, 113, 0.22);
  border-color: var(--signal-rose);
  color: var(--ink-primary);
}

.merge-btn:hover:not(:disabled),
.release-btn:hover:not(:disabled),
.pager button:hover:not(:disabled),
.nav button:hover:not(:disabled) {
  background: rgba(245, 184, 65, 0.22);
  border-color: var(--lantern);
  color: var(--ink-primary);
}

.fix-ci:disabled,
.merge-btn:disabled,
.release-btn:disabled,
.pager button:disabled,
.nav button:disabled {
  cursor: default;
  opacity: 0.42;
}

/* Expanded detail panel (inset rail slot) */
table.runs > tbody > tr > td.detail-cell,
table.board-table > tbody > tr > td.detail-cell,
.detail-cell {
  padding: 1rem 1.35rem;
  background: var(--bg-rail-slot);
  border-left: 3px solid var(--border-brass);
  border-bottom: 1px solid var(--border-timber);
}

.detail-cell > div,
.panel > div {
  margin-bottom: 0.55rem;
}

.detail-cell > div:last-child,
.panel > div:last-child {
  margin-bottom: 0;
}

.detail-cell b,
.panel b {
  color: var(--ink-secondary);
  font-family: var(--font-mono);
  font-size: 0.76rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-right: 0.4rem;
}

.detail-cell pre,
.panel pre {
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0.35rem 0 0;
  padding: 0.65rem 0.85rem;
  background: var(--bg-void);
  border: 1px solid var(--border-timber);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--ink-primary);
}

.detail-cell pre.failed,
.panel pre.failed {
  color: var(--signal-rose);
  border-color: rgba(248, 113, 113, 0.35);
}

.detail-cell ul,
.panel ul {
  margin: 0.3rem 0 0;
  padding-left: 1.25rem;
}

.detail-cell li,
.panel li {
  margin-bottom: 0.2rem;
}

.subtable {
  border-collapse: collapse;
  margin-top: 0.35rem;
  width: auto;
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.subtable td {
  padding: 0.2rem 0.75rem 0.2rem 0;
  border-bottom: none;
}

.subtable details summary {
  cursor: pointer;
  color: var(--lantern-bright);
  font-size: 0.78rem;
}

.hist-entry {
  margin: 0.45rem 0 0;
  padding-left: 0.75rem;
  border-left: 2px solid var(--border-timber);
}

/* Stability notice footer */
footer.notice {
  margin-top: 2rem;
  padding-top: 1rem;
  border-top: 1px solid var(--border-timber);
  color: var(--ink-muted);
  font-size: 0.82rem;
  line-height: 1.5;
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}
`;

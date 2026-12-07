# Design System: Ghostrail

Visual system for **ghostrail.dev** and Ghostrail brand surfaces, derived from the approved *Perimeter Trestle Express* direction (`seed:8ab6927853e6af91`).

## Visual World

Nocturnal haunted wooden railroad trestle inspired by classic 16-bit Ghost Valley courses, elevated to crisp modern indie-game and developer-tool craft. Deep midnight indigo skies frame dark-timber station decks and burnished brass rails, illuminated by warm rail-lantern amber signals and anchored by the lovable Ghost Conductor mascot.

## Color Tokens

| Token | Value | Role |
|---|---|---|
| `--bg-void` | `#070b19` | Abyssal ground beneath the trestle, footer, scrollbar track |
| `--bg-sky` | `#0b1026` | Primary nocturnal canvas |
| `--bg-sky-mid` | `#131b3a` | Horizon mist and atmospheric lift |
| `--bg-timber` | `#1b1512` | Station decks, flow rows, roadmap panels, blockquotes |
| `--bg-timber-elevated` | `#261d18` | Active sidebar items and hover states on timber |
| `--bg-rail-slot` | `#10162c` | Code blocks, inline code chips, setup steps |
| `--border-timber` | `#3e2f26` | Primary structural border on timber and code frames |
| `--border-brass` | `#8a6632` | Active tabs, callout frames, hover accents |
| `--lantern` | `#f5b841` | Primary CTA fill, active station lamps, focus rings, caret |
| `--lantern-bright` | `#ffd470` | Links, inline commands, active tab badges |
| `--lantern-ink` | `#1a1208` | High-contrast ink on lantern-amber buttons |
| `--ink-primary` | `#f4f1ea` | Headlines and primary copy (>14:1 on `--bg-sky`) |
| `--ink-secondary` | `#b5c2df` | Body prose and descriptions (>8:1 on `--bg-sky`) |
| `--ink-muted` | `#8493b5` | Metadata, dates, license notes (>5:1 on `--bg-sky`) |
| `--signal-green` | `#4ade80` | Shipped status and CI gate pass |
| `--signal-rose` | `#f87171` | `auto_merge = false` human-merge-gate indicator |

## Typography

Self-hosted variable `.woff2` fonts under `website/public/fonts/`:

- **Display:** `Bricolage Grotesque` (400–800), tight tracking (`-0.025em` to `-0.03em`), balanced line wraps (`text-wrap: balance`).
- **Body:** `Onest` (400–700), 16px base, 1.6 line-height, 65–72ch measure on prose.
- **Mono / Data:** `JetBrains Mono` (400–700), `font-variant-numeric: tabular-nums` on version pills, phase tags, and station status readouts.

## Mascot & Signature Motion

- **Ghost Conductor (`website/public/images/ghost-conductor.jpg`):** Plump, welcoming white ghost in a dark navy-and-brass `G` conductor cap holding a glowing amber railway lantern.
- **Perimeter Trestle Express (`website/public/images/ghost-train.png` + `PerimeterTrestle.astro`):** Continuous SVG wooden railroad trestle framing the hero viewport with the Ghost Conductor's steam locomotive traveling smoothly along the closed track via `getPointAtLength`. Respects `prefers-reduced-motion: reduce` and provides an explicit Pause/Resume train control.

## Browser Surfaces & Accessibility

- Custom `::selection` (28% lantern tint), `caret-color: var(--lantern)`, themed scrollbars, `2px solid var(--lantern)` focus-visible outlines, skip-to-content link, and semantic `tablist`/`tabpanel` controls for the 6-stage loop and `ghostrail.toml` switcher.

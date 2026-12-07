# Design System: Ghostrail

Visual system for **ghostrail.dev** and Ghostrail brand surfaces, derived from the approved *Lantern Signal Station* direction (`seed:8ab6927853e6af91`).

## Visual World

Nocturnal haunted wooden railway viaduct inspired by classic 16-bit Ghost Valley courses and luminous station lanterns, elevated to crisp modern indie-game and developer-tool craft. Deep midnight indigo skies frame a 3/4-perspective wooden trestle bridge, timber-framed railway departure boards, a scalloped-corner brushed-brass railway ticket CTA, and a timber-and-slate Station Timetable anchored by the lovable Ghost Conductor mascot.

## Color Tokens

| Token | Value | Role |
|---|---|---|
| `--bg-void` | `#070b19` | Abyssal ground beneath the trestle, footer, scrollbar track |
| `--bg-sky` | `#0b1026` | Primary nocturnal canvas (`#0b1127` hero sky seam) |
| `--bg-sky-mid` | `#131b3a` | Horizon mist and atmospheric lift |
| `--bg-timber` | `#1b1512` | Station decks, departure bar, timetable borders, blockquotes |
| `--bg-timber-elevated` | `#261d18` | Active sidebar items and hover states on timber |
| `--bg-rail-slot` | `#10162c` | Code blocks, inline code chips, setup steps |
| `--border-timber` | `#3e2f26` | Primary structural border on timber and code frames |
| `--border-brass` | `#8a6632` | Active tabs, callout frames, hover accents |
| `--lantern` | `#f5b841` | Primary brass ticket CTA, signal lamps, focus rings, caret |
| `--lantern-bright` | `#ffd470` | Links, inline commands, active tab badges |
| `--lantern-ink` | `#1a1208` | High-contrast ink on brass ticket and amber badges |
| `--ink-primary` | `#f4f1ea` | Headlines and primary copy (>14:1 on `--bg-sky`) |
| `--ink-secondary` | `#b5c2df` | Body prose and descriptions (>8:1 on `--bg-sky`) |
| `--ink-muted` | `#8493b5` | Metadata, dates, license notes (>5:1 on `--bg-sky`) |
| `--signal-green` | `#4ade80` | Shipped status and CI gate pass |
| `--signal-rose` | `#f87171` | Human-merge-gate indicators |

## Typography

Self-hosted variable `.woff2` fonts under `website/public/fonts/`:

- **Display:** `Bricolage Grotesque` (400–800), tight tracking (`-0.025em` to `-0.03em`), balanced line wraps (`text-wrap: balance`).
- **Body:** `Onest` (400–700), 16px base, 1.6 line-height, 65–72ch measure on prose.
- **Mono / Data:** `JetBrains Mono` (400–700), `font-variant-numeric: tabular-nums` on version pills, phase tags, and timetable badges.

## Mascot & Signature Motion

- **3D Wooden Viaduct & Hanging Lanterns (`website/public/images/viaduct-plate.jpg`):** 3/4-perspective weathered wooden trestle bridge with cross-braced piers and two glowing hanging brass station lanterns.
- **Animated 3D Locomotive & Ghost Conductor (`ghost-train-3d-body.png` + `ghost-conductor-cab.png`):** Holds for 2 seconds on initial land while live billowing steam puffs rise from the smokestack and the Ghost Conductor floats, waves, and winks inside the cab, then eases smoothly into a continuous glide along the 3D steel rail. Respects `prefers-reduced-motion: reduce` and provides an explicit Pause/Resume train toggle.
- **Ghost Conductor Portrait (`website/public/images/ghost-conductor.jpg`):** Plump, welcoming white ghost in a dark navy-and-brass `G` conductor cap holding a glowing amber railway lantern.

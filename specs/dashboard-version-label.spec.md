# Spec: dashboard version label (TJ-1673)

Source of intent: TJ-1673 ("Add the ghostrail version number on the dashboard
for quick reference"). The tracker item carries no further description, so
this spec is written from the issue title and the dashboard's current
behavior, not from the implementation it accompanies.

## Problem

`ghostrail dashboard` (`src/dashboard/page.ts`, served by
`src/dashboard/server.ts`) is the cross-ghostrail page an operator opens to
see what every registered ghostrail is doing. It has no indication anywhere
of which ghostrail version rendered it. An operator comparing behavior across
machines, or checking whether a fleet has picked up a recent release, has to
shell out to `ghostrail --version` on each host instead of reading it off the
page they already have open. This is specifically about `ghostrail
dashboard`: `docs/index.md` already treats "the dashboard" and "the board"
(`ghostrail board`, `src/board/page.ts`) as two distinct things, and the
issue's own title says "the dashboard," so `ghostrail board` is unaffected by
this change.

## Behavior

- `src/dashboard/page.ts` imports `VERSION` from `../version.js` (the same
  module `src/cli.ts` and `src/commands/help.ts` already use) and interpolates
  it into `DASHBOARD_PAGE_HTML` at module load time, exactly like
  `IN_PROGRESS_STATE` is already interpolated into the page's script block.
- The version renders next to the page's `<h1>ghostrails</h1>` heading, as
  static markup (no script-side rendering, no API round trip): it is available
  the instant the page loads, before the first `/api/ghostrails` fetch
  resolves.
- It is spelled `v<VERSION>` (for example `v0.19.0`), muted rather than
  emphasized, matching the page's existing convention for secondary metadata
  (`.sub`, `.path`) of reduced opacity rather than a bold or colored treatment.
- If `VERSION` cannot be resolved (the `version.ts` fallback), the label shows
  `v0.0.0` rather than being omitted: a wrong-looking version is a more useful
  signal to an operator than a silently missing one.

## Unaffected

- `ghostrail board` (`src/board/page.ts`): the issue is scoped to `ghostrail
  dashboard`, which this repo's own docs already treat as the distinct thing.
- `src/version.ts`: unchanged. This spec only adds a new consumer of the
  existing `VERSION` export.
- The dashboard's API surface, polling behavior, and every other rendered
  element: unchanged.

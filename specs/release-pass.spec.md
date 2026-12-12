# Spec: a release pass and a dashboard release button (TJ-1679)

Source of intent: TJ-1679. Written before the implementation.

## Problem

Every ghostrail factory resolves issues and folds in review feedback, but
cutting a release is still a fully manual chore: bump `package.json`, write a
`CHANGELOG.md` entry, commit, tag, and push the tag so CI can publish. What
"release" even means is repo-specific — for ghostrail it is an npm publish
gated on a `v*` tag (`.github/workflows/release.yml`); for another repo it
could be an npm publish plus a zip artifact uploaded for a browser extension
store. There is no agent-invoked pass for this at all, and no way to kick one
off short of running a command by hand.

## Behavior

### Config: an optional `[release]` section (`src/config/schema.ts`, `src/config/load.ts`)

- `GhostrailConfig` gains an optional `release?: ReleaseConfig`, where
  `ReleaseConfig` is `{ prompt: string }`.
- Absent by default: a `ghostrail.toml` with no `[release]` table parses
  exactly as it does today, and `config.release` is `undefined`. This is the
  "default false" flag the issue asks for — there is no separate boolean next
  to it, because a repo that has turned release on has nothing else to
  configure until it needs a different prompt.
- Present: `prompt` is required (`ctx.requiredString`, same as
  `[respond].prompt` and `[triage].prompt`); its absence is a validation error
  at `release.prompt`. `[release]` needs no `eligible` filter (there is no
  tracker queue behind a release) and no `every` (see "Always due, never
  periodic" below).
- `root.release` present but not a table: error at `release`, `"must be a
  table"`, matching `validateRespond`/`validateTriage`.

### The release pass (`src/release/release.ts`)

A release run has no tracker item behind it: its `WorkItem` is the fixed pair
`{ id: "release", title: "cut a release" }`, and its `claimed` event carries
`kind: "release"` (the existing, previously-unused `RunRow.kind` field, first
put to use by triage).

- **Provisioning.** `mode: "attach"`, `branch` and `baseBranch` both
  `config.factory.baseBranch` (typically `main`). A release is not feature-branch
  work behind a PR; it lands on the branch CI publishes from.
- **The agent runs with `[release].prompt`** (the same swap-in
  `buildRespondDeps` already does for `[respond].prompt`), and, unlike the
  resolve-issue and respond prompts, is not told to avoid git. Bumping the
  version, writing the changelog entry, committing, tagging, and pushing the
  tag *is* the release, so the release prompt owns those steps itself via its
  own `Bash` tool calls rather than handing a diff back for the factory to
  commit. This is a deliberate, documented exception to the "the factory owns
  commits" rule the other prompts state.
- **No gate.** Exactly like the respond pass, `release.ts` runs no separate
  gate step; the release prompt itself is responsible for running the repo's
  lint/typecheck/test commands before it commits, the same way the respond
  prompt is responsible for running them before reporting `done`.
- **Outcome mapping**, from the agent's `.ghostrail/result.json`:
  - `done` → run state `"released"`, `summary` carried over as-is.
  - `blocked` → run state `"blocked"`, `summary` set to the questions.
  - `failed` → run state `"failed"`, `summary`/`error` set to the error.
  - `noop` → run state `"noop"`, `summary` set to the reason when the agent
    gave one.
  - `"released"` is release's own terminal word, distinct from the fix loop's
    `"done"`, the same way respond's completed state is `"responded"` rather
    than `"done"`. The dashboard and board render an unrecognized state with
    no special color, exactly as they already do for `"responded"`.
  - A `"released"` run means the factory pushed the tag that triggers CI's
    publish job, not that npm has confirmed the package is live — the same
    boundary the fix loop already draws around a PR's `"done"` state, which
    means "opened", not "merged and green". Whether the publish itself
    succeeded is visible from the pushed tag's Actions run, same as a PR's CI
    status is a separate, live-polled fact rather than baked into `"done"`.
  - Every event (`claimed`, `provisioned`, `agent_finished`, `outcome`) is
    emitted through the same `EventSink`/`RunStore` every other pass writes
    to, so a release run appears in the board and the dashboard's ordinary run
    listing like any other row, with `(release)` next to its item label from
    the existing `r.kind` rendering.
- **Requesting a release** (`requestRelease`) mints a run id, atomically
  publishes `<state dir>/release-request.json` (`{ runId, requestedAt }`) as
  the pending request, and only if this caller created the file emits its
  `claimed` event (so a run shows up in the store, and therefore on the
  dashboard, as `in-progress` right away). Requesting while one is already
  pending is idempotent: it returns the existing request without emitting a
  duplicate `claimed` event, so two clicks (or a click plus a concurrent
  `ghostrail release`) never open two rows for the same release.
- **`releaseTick`** (the `watch` pass): reads the pending request; with none,
  it is a no-op that returns `undefined` and costs nothing. With one, it
  acquires the repo lock (skipping and leaving the request on disk if another
  pass holds the lock), re-reads and clears the request file under the lock
  before launching the release run, so a failed or crashed release does not
  wedge the pass into retrying forever, and a genuinely new request after a
  failure starts a fresh row.
- **`releaseNow`** (`ghostrail release`, the one-shot CLI command): requests a
  release first (continuing one already pending rather than opening a second),
  then tries to acquire the repo lock. If another pass already holds the lock,
  it leaves `release-request.json` on disk for `watch` to pick up and returns
  `state: "queued"`. When the lock is acquired, it clears the request under
  the lock and runs the release immediately in the calling process. This is
  what lets a human, or this repo's own dogfood config, exercise the whole pass
  without a `watch` daemon running.
- Every step best-effort emits its event through `emitEvent` (never lets a
  storage hiccup fail the run) and always tears down the workspace in a
  `finally`, matching `respondToPr`'s shape.

### `ghostrail release` (`src/cli/commands.ts`, `src/cli.ts`)

- New command, dispatched from `src/cli.ts` alongside `run`/`respond`/`triage`.
- `config.release === undefined` → prints
  `"no [release] section in the config; add one to use \`ghostrail release\`\n"`
  to stderr and exits 1, matching the existing `triage`/`respond` guard
  wording.
- Unlike `respond`/`triage`, does not require `LINEAR_API_KEY`: a release
  touches no tracker item, so a repo whose source is Linear does not need that
  key set just to cut a release.
- Prints the `ReleaseResult` JSON (redacted) to stdout; exits 1 when the state
  is `"failed"`, 0 otherwise — the same convention `run`/`respond`/`triage`
  use.

### `watch` runs the release pass too (`src/loop/schedule.ts`, `src/cli/commands.ts`)

- `PASS_ORDER` gains `"release"` at the end: `["fix", "respond", "triage",
  "release"]`.
- **Always due, never periodic.** Unlike respond and triage, a release pass
  has no `every`: it is scheduled at all only when `[release]` is configured,
  and once scheduled it is checked on every base tick, the same as `fix`,
  because checking for a pending request costs one file read and is a no-op
  the overwhelming majority of ticks. There is deliberately no interval to
  tune, because the pass only ever does real work in response to an explicit
  request (the dashboard button or `ghostrail release`), never on a timer —
  nothing should ever cut a release unattended just because a clock ran out.
  `duePasses` takes this as `intervals.release?: true` (present when the pass
  is wired up), distinct from `respond`/`triage`'s numeric interval fields.
- `schedulablePasses` wires `passes.release` from `buildReleaseDeps` exactly
  when `config.release !== undefined`, matching `passes.respond`/`passes.triage`.
- The `", plus X and Y"` watch-startup banner (`describeSchedule`) lists
  `release` alongside `respond`/`triage` when it is wired up.
- A release pass that throws is logged and does not stop the tick or the
  loop, the same failure isolation every other pass already has.

### The dashboard release button (`src/dashboard/*`)

- `DashboardDeps` gains `releaseEnabled(path: string): Promise<boolean>`
  (required, like `health`: reading a repo's own `ghostrail.toml` needs no
  credentials) and an optional `releaseTrigger(entry: Ghostrail): Promise<{
  runId: string }>` (optional like `mergeTrigger`, for the same "still serves
  everything else" reason, though the real implementation never omits it —
  queuing a request is a local file write, not a `gh` call).
- `GhostrailView` gains `releaseEnabled: boolean`, computed in `collectViews`
  as `health === "ok" && (await deps.releaseEnabled(entry.path))` — a
  ghostrail whose config cannot even be found is never offered a release
  button.
- **The button** (`src/dashboard/page.ts`): each ghostrail's `.top` header row
  gains a "release" button immediately after the existing "review" link,
  rendered only when `g.releaseEnabled` is true. Clicking it disables the
  button, `POST`s `/api/release?path=<that ghostrail's path>`, and shows the
  result inline (`"queued — the next watch tick will cut it"`, or the error) —
  the same transient, re-render-clears-it feedback the existing merge button
  already gives, not a claim that the release finished.
- **Watching it happen** needs no new UI: once queued, the release's `claimed`
  event makes it show up as an ordinary `in-progress` row in that ghostrail's
  run table on the next 10-second poll (`GET /api/ghostrails` already returns
  whatever `listRuns` holds), and it flips to its terminal state
  (`released`/`blocked`/`noop`/`failed`) the same way every other row does,
  through the same polling loop. This is the "in progress" then "done" the
  issue asks for.
- **`POST /api/release`** (`src/dashboard/routes.ts` for the route, `server.ts`
  for the handler), in the same precedence order `/api/merge` already
  established:
  - Any method other than `POST`: 405, `{ error: "use POST" }`.
  - A cross-origin write (`isCrossOriginWrite`): 403.
  - Missing or empty `path`: 400, `{ error: "expected ?path=<ghostrail path>" }`.
  - `path` matching no registered ghostrail: 404,
    `{ error: "no registered ghostrail at that path" }`.
  - `releaseEnabled` false for that ghostrail (no `[release]` section, or its
    config cannot be read): 404,
    `{ error: "no [release] section configured for this ghostrail" }`.
  - No `releaseTrigger` dep configured: 503,
    `{ error: "this dashboard cannot trigger a release" }`.
  - `releaseTrigger` rejects: 502, `{ queued: false, error: <message> }`, never
    a 500.
  - Otherwise: 200, `{ queued: true, runId: <id> }`.

## Unaffected

- `ghostrail board` (`src/board/*`): no release button, no `/api/release`
  route. Per `specs/dashboard-review-mode.spec.md`'s precedent, the per-repo
  board has no cross-ghostrail header row to add one to.
- The fix loop, `ghostrail run`, `resolve-issue.md`, and PR-opening: a release
  run never opens a pull request and never touches `Publisher`/`GitHost`
  directly; the release prompt pushes straight to the base branch itself.
- `[output].auto_merge`: stays `false`, never read by this feature.
- `respondTick`/`triageTick` and their config sections: untouched. Release is
  a fourth, independent pass, not a mode of either.
- `GET /api/ghostrails`, `GET /api/runs`, `GET /api/pr-status`,
  `GET /api/artifact`, `POST /api/watch`, `POST /api/merge`: unchanged in
  shape and behavior.
- Token authentication and the non-loopback bind rule: `POST /api/release` is
  gated exactly like every existing route.
- What "a release" concretely does (which files change, whether anything
  beyond npm gets published) is entirely the prompt's business, per repo —
  `release.ts` never inspects `package.json`, `CHANGELOG.md`, or any
  repo-specific artifact.

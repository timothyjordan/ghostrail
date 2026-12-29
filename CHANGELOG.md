# Changelog

All notable changes to ghostrail are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.31.0](https://github.com/timothyjordan/ghostrail/compare/v0.30.0...v0.31.0) (2026-12-29)


### Features

* spawn per-cycle child sub-issues for recurring items (TJ-2373) ([#205](https://github.com/timothyjordan/ghostrail/issues/205)) ([5461737](https://github.com/timothyjordan/ghostrail/commit/54617379950726900307293c33ed0472d7b6e485))

## [0.30.0] - 2026-12-24

### Added

- **DCO commit and merge sign-off via `[output].signoff`.** Added the optional
  boolean `[output].signoff` config setting (default `false`) and displayed
  `output.signoff` in effective config output (`formatEffectiveConfig`). When
  enabled, Ghostrail passes `-s` to `git commit` across `run`
  (`GitHubPublisher`), `respond` (human feedback, green-gate fixes, and conflict
  resolution via `commitAndPush`), and `learn`, and passes `--signoff` to clean
  `git merge --no-edit` commits so git appends a `Signed-off-by` trailer for
  DCO-enforced repositories (TJ-2311, #201).

### Changed

- **`ghostrail learn` documentation across docs, README, and skill.** Documented
  the `[learn]` config section, privileged-change keys and paths, `watch` and
  `cron` scheduling, `board` pass rows, and `/ghostrail` skill guidance across
  `docs/config.md`, `docs/setup.md`, `docs/index.md`, `docs/board.md`,
  `docs/factory-research.md`, `README.md`, and `skill/ghostrail/SKILL.md`
  (#199).
- **Apache-2.0 open-source positioning in docs and PR template.** Removed
  open-core, hosted/paid component, and hosted-board wording from
  `CONTRIBUTING.md`, `README.md`, `SPEC.md`, and
  `.github/PULL_REQUEST_TEMPLATE.md` (TJ-2345, #200).

## [0.29.0] - 2026-12-13

### Added

- **`ghostrail learn` self-improvement stage.** Added the `[learn]` config
  section, `ghostrail learn` CLI command (with `--dry-run` and
  `--once <filter>`), scheduled `learn` pass inside `ghostrail watch` and
  `ghostrail start`, and bundled `prompts/learn.md` template. Scans merged
  base-branch history for eligible human edits after an AI baseline commit,
  gathers filtered human review comments, and opens or updates idempotent
  content-hashed PRs on `learn/<identifier>` branches (configurable via
  `[learn].branch_prefix`) editing only `[learn].targets` without self-editing
  mid-run. Flags privileged configuration edits in PR bodies and review output
  for explicit human sign-off (TJ-1403, TJ-1404, TJ-1405, #196).
- **Next-steps guide after `ghostrail install`.** Printed a non-blocking
  `Next steps:` block on successful installs with both a coding-agent prompt
  (`/ghostrail`) and CLI continuation commands (`ghostrail init code &&
  ghostrail doctor`, `ghostrail start --interval 5m`), and updated
  `ghostrail help install` (TJ-2325, #197).

## [0.28.1] - 2026-12-13

### Changed

- **Host `gh` and `git` authentication in `ghostrail doctor` and `secrets-setup`.**
  Updated `runDoctor` and `checkGithubCredential` to recognize an existing host
  `gh auth login` session on `local-worktree` without requiring `GH_TOKEN` or
  `GITHUB_TOKEN`, run `probe:github-auth` and `probePrCommentAuthors` against
  that host `gh` login, warn on `container` runs (where HTTPS pushes and
  `[release]` passes still need `GH_TOKEN`) and under `--quick`, and clarify
  optional `GH_TOKEN` usage in `secrets-setup`, `SKILL.md`, and docs
  (TJ-2319, #194).

## [0.28.0] - 2026-12-12

### Added

- **Multi-agent `secrets-setup` stubs.** Expanded `DEFAULT_FORWARD_ENV`,
  `KNOWN_SECRETS`, and `ALLOWED_REPO_ENV_KEYS` so `ghostrail install` and
  `ghostrail secrets-setup` scaffold commented placeholders for every compatible
  agent connector (`claude-code`, `codex`, `antigravity`, and `muse`) alongside
  GitHub and Linear, with header and per-key comments explaining when host CLI
  login works on `local-worktree` without an API key (TJ-2315, #192).
- **Host-login awareness in `ghostrail doctor`.** Updated
  `checkAgentAuthCredential` so non-Claude connectors pass cleanly on
  `local-worktree` using host CLI login, validate `AGY_ADC_AUTH` values, warn on
  deprecated `ANTIGRAVITY_API_KEY`, and warn on `container` runs that lack
  forwarded credentials or mounted Google Cloud ADC files (TJ-2315, #192).

### Security

- **Per-connector container credential forwarding.** Narrowed
  `CONTAINER_DEFAULT_FORWARD_ENV` to shared GitHub credentials (`GH_TOKEN`,
  `GITHUB_TOKEN`) so `containerForwardEnv` forwards only the active connector's
  `authEnvVars` plus shared GitHub vars, excluding `LINEAR_API_KEY` and
  unrelated agents' keys (TJ-2315, #192).

### Fixed

- **Antigravity CLI (`agy`) authentication.** Replaced the unused
  `ANTIGRAVITY_API_KEY` env var on `antigravityConnector` with `agy`'s actual
  headless env vars (`GEMINI_API_KEY` and `AGY_ADC_AUTH`) and updated probe
  guidance, `ALLOWED_REPO_ENV_KEYS`, docs, and bundled skill instructions to
  reflect cached `agy` subscription login, Gemini API key setup, and Google
  Cloud ADC (TJ-2315, #192).
- **Website docs navigation layout shift and FOUS.** Eliminated flash of
  unstyled content and layout shift on `ghostrail.dev` docs navigation, added
  trailing slashes to remaining docs links, and bounded `/fonts/*` cache
  `max-age` (TJ-2314, #191).

## [0.27.0] - 2026-12-12

### Added

- **GitHub Issues triage, epic dependencies, and source-aware doctor.** Added
  `source.in_progress_label` and `source.human_assignee` configuration for
  GitHub Issues, implemented `TriageSource` decomposition, sub-issue and
  blocked-by dependency resolution, and updated `ghostrail doctor` with a live
  source-aware GitHub Issues auth probe (TJ-2302, #184).
- **Machine-level `ghostrail uninstall` command.** Added `ghostrail uninstall`
  with an interactive terminal multiselect prompt (and `--dry-run`, `--yes`,
  `--purge`, and per-component flags) to cleanly remove generated systemd units,
  global agent skills, the global CLI package, and optional container image,
  config, and state directories while leaving per-repo files intact
  (TJ-2307, #188).
- **Inline PR review replies and optional feedback acknowledgment.** Extended
  `ghostrail respond` to fetch line-level PR review comments (using parent
  review `submitted_at` timestamps and skipping `PENDING` drafts), render file
  path, line, and diff hunk context in `.ghostrail/feedback.md`, reply in-thread
  with `<!-- ghostrail -->`, and optionally add `:rocket:` reactions on GitHub
  and resolve top-level Linear comment threads when `[respond].ack = true`
  (#189).
- **Operator-layer container env forwarding and bind mounts.** Added
  operator-only `[backend].forward_env` and `[backend].mounts` (read-only by
  default, using `--mount type=bind` and name-only `-e KEY` forwarding with
  secret redaction) for content and research factories running on the
  `container` backend (#189).
- **Agent tool denylist, publisher path guardrails, negative label filters, and
  draft-then-ready PRs.** Added repo-committable `[agent].disallowed_tools`,
  `[output].allowed_paths` and `[output].forbidden_paths` glob guardrails across
  `run`, `respond`, green-gate, and merge-conflict passes, case-insensitive
  `exclude_labels` in `[source.eligible]` and `[triage.eligible]` (pushed into
  Linear's server-side filter as well as GitHub Issues), and
  `[output].open_as_draft_then_ready` (#189).
- **Maintenance parity for cron and container schedules.** Added
  `ghostrail maintain` (`--dry-run`, `--json`) to run merged-branch pruning and
  `[retention]` store cleanup under the global lock, plus throttled
  opportunistic retention pruning at the end of `ghostrail run` (#189).

### Security

- **Hardened container mounts, env forwarding, and path guardrails.** Stripped
  `backend.forward_env` and `backend.mounts` from repo-committed
  `ghostrail.toml` files, rejected reserved container paths (`/work`,
  `/workspace`, `/ghostrail-profile`, `/tmp`, `/proc`, `/sys`, `/dev`) and
  reserved env names (`HOME`, `PATH`, `DOCKER_*`), and anchored path guardrails
  to immutable pre-agent and remote PR commits with `--no-renames`, verbatim
  path matching, and detached-HEAD checks (#189).

### Fixed

- **GitHub Issues self-hosting safety.** Emitted same-repo and cross-repo
  `Closes` keywords in PR bodies for GitHub issues, prevented single-account
  handback re-run loops using a dedicated handback marker, preserved queue
  labels and blocker scope on handback, and filtered in-progress labeled issues
  out of `listEligible` (TJ-2304, #187).
- **Non-interactive `ghostrail install` default.** Skipped the interactive
  container image build prompt during `ghostrail install` unless `--image` is
  passed explicitly (TJ-2305, #185).

### Changed

- **Repository greenroom configuration cleanup.** Removed the legacy in-repo
  `ghostrail.toml` from this repository ahead of greenroom reconfiguration and
  updated research prompt references accordingly (TJ-2306, #186).

## [0.26.0] - 2026-12-12

### Added

- **Unified `ghostrail dashboard` CLI and Lantern Signal Station theme.** Styled
  the local board, cross-ghostrail dashboard, and review pages with the
  `ghostrail.dev` Lantern Signal Station palette and bundled offline fonts
  (`assets/fonts/`), unified CLI docs and help under `ghostrail dashboard`
  while keeping `ghostrail board` as a compatibility alias (TJ-2301, #182).
- **Configurable Linear workflow states and triage retry backoff.** Wired
  optional `[source]` `reset_state` and `in_progress_state` keys through config
  loading, `buildSource`, and `buildTriageDeps`, validated explicit Linear state
  names on bootstrap, and applied failure backoff to triage runs so failing
  items do not retry indefinitely (TJ-1484, #177).
- **Shared source-adapter conformance suite.** Added a shared conformance test
  suite covering `LinearSource` and `GitHubIssuesSource`, and hardened Linear
  claim verification and out-of-scope dependency handback (TJ-1396, #180).
- **Factory image refresh and toolchain version reporting.** Updated
  `ghostrail image build` (with new alias `ghostrail image update`) and
  `scripts/build-factory-image.sh` to pass `--pull --no-cache` by default so
  rebuilds pick up newer `node:22-slim`, `gh`, and `@anthropic-ai/claude-code`
  versions, added `--cached` opt-in for Dockerfile iteration, and printed
  installed toolchain versions after builds (TJ-1702, #178).
- **Open-source community files, website refresh, and research cadence.** Added
  `CODE_OF_CONDUCT.md`, GitHub issue/PR templates, `.agents/THIRD-PARTY-NOTICES.md`
  (removing CC-BY-SA vendored skills), refreshed the `ghostrail.dev` landing
  page with accessible hero quickstart tabs and the `ghostrail.dev` custom
  domain route in `website/wrangler.jsonc`, and added the weekly software
  factory research cadence doc and prompt (TJ-2118, #171, #172, #174, #175,
  #181).

### Security

- **Hardened board and dashboard auth for mutating routes.** Refused all
  mutating `POST` routes with `403` when serving off loopback with `--no-token`
  while keeping read views available, auto-generated and persisted a `0600`
  dashboard service token during `ghostrail start`, and aligned
  `GHOSTRAIL_BOARD_TOKEN` resolution precedence across `start`, `status`,
  `dashboard`, and `board` (TJ-1554, #179).

### Fixed

- **Custom prompt paths in `init` and `init --diff`.** Mapped prompt targets
  through configured paths in `ghostrail.toml` (including optional and greenroom
  configs), fixed false missing-prompt reports in `init --diff`, and warned when
  plain `init` writes a prompt unreferenced by an existing config (TJ-1634,
  TJ-1635, TJ-1636, #176).
- **Board median run duration accuracy.** Excluded in-flight runs and unsettled
  continued `respond` passes from `medianDurationMs`, and emitted trailing
  outcome events on every `runGreenGateForPr` path (TJ-1569, #173).

## [0.25.0] - 2026-12-11

### Added

- **Pluggable headless agent connectors and worktree-first isolation.** Added a
  shared `AgentConnector` contract and `HeadlessAgentRunner` supporting
  `claude-code`, `codex`, `antigravity`, and `muse`, along with `[agent]`
  `model`, `binary`, and `extra_args` configuration options and worktree-first
  backend defaults (TJ-2114, #152).
- **GitHub Issues source adapter.** Added native GitHub Issues support
  (`source.kind = "github"`) with trusted-author verification alongside Linear
  (TJ-1395, #153).
- **Handheld setup, five-component doctor audit, and green-gate PR loop.**
  `ghostrail init` inspects repository readiness, `ghostrail doctor` audits all
  five factory components and `AGENTS.md`/reporig readiness, unattended runs
  inject an explicit precedence preamble for `AGENTS.md` compatibility, and
  `[review]` supports draft-until-green PR promotion (TJ-2115, TJ-2116, #155).
- **Merged branch pruning.** Added `ghostrail prune` and automatic post-tick
  pruning controlled by `output.retain_merged_branches` while protecting
  unmerged commits on closed PRs (TJ-1567, #156).
- **Per-repo deployment config and fork-safety guard.** Added layered
  deployment config loading, fork detection to prevent accidental writes against
  upstream trackers, and `ghostrail config --effective` (TJ-2140, #157).
- **Anonymous GA4 usage telemetry with opt-out controls.** Added allowlisted
  CLI usage telemetry (`ghostrail telemetry status|enable|disable`, respecting
  `DO_NOT_TRACK`, `GHOSTRAIL_TELEMETRY`, CI defaults, and `[telemetry]`) backed
  by Google Analytics 4 Measurement Protocol with build-time config injection,
  plus direct async GA4 tracking and a `/privacy` opt-out toggle on
  `ghostrail.dev` (TJ-2117, #154, #168).
- **Failed gate output capture and retry context.** Captured bounded, redacted
  output from failed gate commands and passed prior failure context into retry
  prompts (TJ-1574, TJ-1575, #150).
- **Configurable state and artifact retention.** Added `[retention]` settings
  (`enabled`, `runs`, `events`, `artifacts`, `max_artifact_bytes`) with 30-day
  and 256 MiB defaults (TJ-2216, #162).
- **Public documentation site and community docs.** Shipped the `ghostrail.dev`
  Astro site configured for Cloudflare Workers Static Assets, restructured
  documentation, and added `CONTRIBUTING.md` and `SECURITY.md` (TJ-1496,
  TJ-1415, #158, #159, #161, #166).

### Security

- **Security audit remediation.** Remediated all 25 confirmed security audit
  findings and 2 hardening leads across repo config and environment confinement,
  artifact and prompt symlink validation, GitHub `authorAssociation` and
  reviewer enforcement, board/dashboard XSS and CSRF protection, host-side git
  bundle pushes so `GH_TOKEN` stays out of agent containers, and `self-update`
  registry and semver hardening (TJ-2158..TJ-2165, #160).

### Fixed

- **Locking and atomic state persistence.** Hardened `FileLock` owner tokens
  and stale lock reclaim, wired locking across `respond` and `release` passes,
  and moved store, queue, watermark, and release-request writes onto atomic file
  operations (TJ-2216, #162).
- **Board, dashboard, and service hardening.** Hardened loopback host checks,
  URI decoding, request body limits, href validation, overlapping poll ticks,
  and systemd unit percent escaping (TJ-2215, #164).
- **Doctor and config parity.** Closed `claudeProfileDir` and container staging
  gaps in `ghostrail doctor`, unified layered config loading across CLI
  commands, and recognized GitHub App bot logins without a `[bot]` suffix
  (TJ-2218, #163).
- **Provisioning, git conflict handling, and tracker reliability.** Fixed
  conflict detection before staging, `UnresolvedConflictError` and
  `GitCommitError` handling in `respond` and `merge`, Docker/clone I/O timeouts,
  and Linear pagination above 100 items (TJ-2217, #165).
- **Worktree base fetch and factory naming.** Fetched the remote base branch in
  create mode (TJ-1703, #148), derived default `[factory].name` from the repo
  directory, and resolved live factory names in the registry (TJ-1577, TJ-1578,
  #149).

## [0.24.0] - 2026-09-08

### Added

- **Pagination for a ghostrail's run table on the dashboard.** Each
  ghostrail's section on `ghostrail dashboard` was capped at its five most
  recent runs with no way to see anything older short of the single-run
  review mode. `GET /api/runs` gains optional `page` and `pageSize` query
  parameters (1-indexed, defaulting to page 1 and 5 runs per page, clamped to
  a generous upper bound) and a `total` field reporting the ghostrail's full
  run count; sent with neither parameter, the route's existing unsliced
  contract is unchanged, so the review page's own fetches are unaffected.
  The run table now shows a pagination bar with first/back/forward/last
  controls, a "page X of Y" readout, and a page-size dropdown (5 through 30),
  independent per ghostrail, surviving the dashboard's 10-second poll and
  clamping back onto the real last page if a stale page number runs past the
  end (TJ-1697).

### Fixed

- **Every release run on a container backend died the moment the agent
  started.** `runRelease` provisioned its workspace without naming an image, so
  the container backend substituted its own default of `alpine:3`. That image
  satisfies the backend's contract with a shell alone: it carries no git, no
  node, and no claude, so the first `docker exec claude ...` exited 127 with
  `exec: "claude": executable file not found in $PATH` (TJ-1711).

  This is the same defect fixed for the respond pass in TJ-1680. `ReleaseDeps`
  now carries an `image`, set from `config.backend.image` in
  `buildReleaseDeps` and passed through to `provision`, so a release runs in
  the same image the fix loop does. A config that names no image still sends no
  `image` key at all, leaving a backend that needs none (`local-worktree`) to
  decide for itself. Release was the last pass provisioning the default; triage
  and the fix loop already read the configured image.

  Found investigating run `058b519e`, a "cut a release" that failed three
  minutes in while ordinary factory runs against the same configured image the
  same day finished green.

## [0.23.1] - 2026-09-08

### Fixed

- **A signal-killed agent run was reported as a clean exit, and parked as a
  noop.** `spawnCollect` read Node's `code: null` on the `close` event as exit
  0, discarding the `signal` argument beside it. A process killed by a signal
  was therefore indistinguishable from one that exited quietly having printed
  nothing, which is exactly how `claude --output-format json` looks when it dies
  mid-run: it buffers its whole envelope to the end, so the streams are empty.
  The agent adapter read exit 0 with no result document and no output as a
  deliberate `noop`, and the noop path hands the item to a human and
  deliberately does not reset it, so a dead run was parked permanently wearing a
  message that read like a considered decision (TJ-1700).

  A signal death now reports the shell's `128 + signum`, so a SIGKILL reads as
  137 exactly as `docker exec` and a shell already report it, names the signal
  in a new `signal` field on the exec result, and writes a line to stderr saying
  so, since both streams are otherwise empty and the failure would be reported
  with no reason at all. The agent counts it against the **transient**
  allowance, so the item is retried with backoff rather than parked: nothing
  about the change it was making is known to be wrong. A timeout still reports
  124 with `timedOut`, and clean and non-zero exits are unchanged.

  Found investigating why a factory item came back as a noop after 153 seconds
  of real work, having reported no cost.

## [0.23.0] - 2026-09-07

### Added

- **`ghostrail watch --self-update-restart`.** A long-running `watch` used to
  keep running the version it started with until someone noticed it was stale,
  stopped it by hand, updated, and restarted it with whatever flags the original
  invocation had. That is easy to forget on an unattended machine and easy to
  get wrong from memory. With the flag, `watch` checks whether the registry
  publishes a newer version, and if so updates and relaunches itself with the
  same `watch` arguments. It never updates mid-tick: killing the process while
  an agent run, a gate, or a publish is in flight would abandon that work
  exactly as a crash would (TJ-1655).

- **A pre-alpha notice on the CLI and both boards.** The README has carried a
  "Status: pre-alpha" callout since the first commit, but npm is public and
  someone can arrive from a search or an `npx` one-liner without ever opening
  it. `STABILITY_NOTICE` in `src/version.ts` is now the single source of that
  one sentence, printed by `ghostrail install` and `ghostrail init` and rendered
  on the board and the dashboard, so the wording cannot drift between surfaces.
  Nothing refuses to run and nothing asks for confirmation: it is a notice, not
  a gate (TJ-1595).

- **Recurring issues, tagged with a hashtag.** An issue whose title or
  description carries `#daily`, `#weekly`, `#monthly`, or `#every-<n><h|d|w>`
  (e.g. `#every-3d`) re-runs on that interval instead of running once, so a
  standing task such as a weekly research report keeps going without a human
  resetting it by hand. On a `done` outcome the item posts the time it is next
  eligible and returns to the pool; on the next tick a recurring item whose
  recorded time is still in the future is dropped before the item cap. Only
  tagged items pay a tracker read for the check, and `noop`, `blocked`,
  `failed`, and untagged items behave exactly as before (TJ-1599).

- **A branch per cycle for a recurring item.** A branch name is derived from
  the item id and title, so every cycle of a recurring item would reuse one
  branch. The engine always branches fresh from the base, so the second cycle
  diverged from what the first pushed, and the publisher refuses to force-push
  over a branch that still has an open PR. The second cycle therefore failed
  outright whenever its predecessor was unmerged, which is exactly the case
  recurrence exists to serve, and because the next-due marker is only written on
  a `done` outcome the item stayed due and burned a full agent run per retry
  until the transient allowance abandoned it (TJ-1689).

  A recurring item's branch now carries a tag naming its cycle, taken from the
  "next eligible" timestamp that made it due. That timestamp only changes on a
  `done` outcome, so every attempt at one cycle shares a branch and keeps the
  existing force-push recovery, while the next cycle gets a branch of its own.
  A non-recurring item, and a recurring item's first cycle, keep exactly the
  branch name they had.

### Fixed

- **The board's `twirlLooksOpen` helper could report a detached node as open.**
  The same defect as the dashboard one below, in `e2e/board-detail.spec.ts`, and
  hardened the same way before it could start failing. The helper read
  `getComputedStyle(el).transform` with no check that the element was still in
  the document. The board rebuilds its table on its poll, which detaches the
  node a locator has already resolved, and a detached node reports every
  property as `""`. That is neither `"none"` nor the identity matrix, so a raced
  read counted as a rotation and called a collapsed twirl open.

  Only false failures were possible, never a missed regression: both call sites
  assert the helper returns `false`. A read that races a re-render now reports
  as undefined rather than letting `""` masquerade as a rotation, and the one
  snapshot call site retries past that case only. Assertion strength is
  unchanged, and it was verified to still fail when a twirl is genuinely left
  looking open (TJ-1698).

- **The collapsed-twirl dashboard e2e test read a detached node and always
  failed.** `e2e/dashboard-state.spec.ts` captured its collapsed reference from
  the control twirl immediately after `page.goto("/")`. The dashboard re-renders
  on its first poll, so the node the locator had resolved was already detached
  when `evaluate` ran, and `getComputedStyle` on a detached node reports every
  property as `""`. A `?? ""` fallback dressed that failed read up as a real
  style, so the reference became `""` while the final poll correctly read the
  attached twirl as `"none"`. The two could never match. It failed on every run
  including both CI retries, on `main` as well as on branches, so it was
  blocking every PR's CI (TJ-1688).

  The transform is now read only off a node that is still connected, a failed
  read reports as undefined rather than `""`, and the target and the control are
  compared in one pass inside the poll so a re-render between the two reads
  cannot measure a stale look against a fresh one. The oracle is unchanged.

## [0.22.0] - 2026-08-28

### Added

- **A release button on the dashboard, and a `release` pass behind it.** What a
  release means differs per repo: for ghostrail it is an npm publish, for
  another it might be a zip pushed to GitHub artifacts as well. So the button
  runs a prompt rather than a hard-coded procedure (TJ-1679).

  A new optional `[release]` config section (`prompt` required, absent by
  default) gates everything. A ghostrail that has one gets a "release" button
  next to "review" on the dashboard; one that does not is unchanged, with no
  button and no new route reachable for it.

  Clicking it `POST`s `/api/release`, which queues a request the same way
  `/api/merge` posts its trigger comment. The dashboard deliberately never runs
  an agent itself. `requestRelease` mints a run id and emits its `claimed` event
  immediately, so the run appears as `in-progress` in the ordinary run table
  right away, and moves to `released`/`blocked`/`noop`/`failed` through the same
  store every other pass writes to. No new status-polling UI exists, because
  none was needed.

  `release` joins `PASS_ORDER` as a fourth pass. It never runs on a timer: once
  `[release]` is configured, `watch` checks for a pending request each base tick
  and acts only on one. `ghostrail release` runs it immediately.

- **CI failures are visible, and can be handed back to the factory.** A run's PR
  could pass ghostrail's own gate and then fail GitHub Actions, with nothing on
  the board or dashboard saying so short of expanding the row (TJ-1670).

  Both views now poll PR status for every collapsed `done` row with an open PR,
  not just expanded ones, and show `CI failed` in place of `done` once a check
  is confirmed failing. `hasFailingCheck` is the single shared rule for what
  counts: a present conclusion that is not `success`.

  A `ci-failed` row gains a "fix CI" button that queues the PR on a small
  on-disk queue beside the existing watermark file, so no live GitHub or Linear
  call happens from the board or dashboard process. The next `respond` tick
  reads that queue, drops entries whose PRs are no longer open or no longer
  failing without ever running the agent, and for one still failing posts a
  marked comment on the PR (and the tracker issue, when the branch resolves to
  one) before attempting anything. Announcing first is the point: it stops a
  human duplicating work the factory has already picked up.

### Fixed

- **The dashboard log was always empty.** `watch.log` did not exist on disk for
  any ghostrail, while `next-tick.json` beside it was current, so every expanded
  log section read "no log yet" (TJ-1682).

  `cmdWatch` built its persisting logger *after* `prepareLoop` had already built
  the loop deps around a plain one. Everything the loop narrates goes through
  the deps' logger, so the persisting copy only ever saw the three things
  `watchLoop` itself logs: a pause, a resume, and a tick that throws. A healthy
  loop nobody pauses calls it zero times.

  `prepareLoop` now takes an optional logger factory, keyed on the state
  directory it resolves, since only it knows that path. `watch` is the only
  caller that passes one. A tick's per-pass result goes through that logger too,
  rather than straight to stdout past every logger.

- **The countdown froze at "due now" for the whole of a long tick.**
  `next-tick.json` was only written after a tick finished, and a tick that
  outlasts the interval is the ordinary case for an agent-backed repo, not an
  edge case: one real tick ran 62 minutes against a 5m interval, leaving the
  countdown dead for 57 of them (TJ-1683).

  The file now also carries `tickStartedAt`, written at the top of each tick and
  cleared when it ends, and the dashboard reads "ticking now" while one is
  running. `watch` clears a stale marker at startup, the one moment it can be
  certain no tick of its own is running, so a process killed mid-tick cannot
  leave it set forever. The paused case is unchanged and still reaches "due now"
  and stays there: a paused loop never reaches the tick callback.

- **Resolve-conflicts-and-merge failed on a PR it had just fixed.** The flow
  resolved the conflicts, pushed, and called `gh pr merge` three seconds later.
  The forge had not recomputed mergeability for that commit yet, so it answered
  about the head the push had replaced: the conflicted state the flow had that
  moment finished fixing (TJ-1684).

  `mergePr` now takes the SHA the caller pushed and waits until the forge
  reports that exact commit as the PR's head with a settled mergeability.
  Waiting on the SHA rather than on a delay is the point: a sleep only narrows
  the window, and a stale answer cannot be told from a real one unless you check
  what it is an answer *about*. A still-computing answer keeps the wait going; a
  conflicting answer about the new head ends it, and the merge then fails with
  the forge's own reason. The wait is bounded, and running out does not skip the
  merge: it attempts it anyway and lets the merge report why, because everything
  being waited on is the forge being slow. A branch already up to date pushes
  nothing and waits for nothing.

- **The dashboard e2e fixture never gained the release dep.** `releaseEnabled`
  landed as a required method that `collectViews` calls for every entry, and
  `e2e/dashboard-fixture.mjs` was not updated. It is plain `.mjs`, so nothing
  typechecks it: the missing method was not a build error but a `TypeError` at
  request time, a 500 on `/api/ghostrails`, and a page that rendered its error
  paragraph and no rows. Twenty-four dashboard specs failed as a result, not one
  of them naming the release button.

### Notes

Three bugs in this release were found by using the thing rather than by reading
the diff, and each had passing tests over the parts it was assembled from.

`appendLog`, `readLog`, and the next-tick readers were all covered in isolation
and all passed while the log stayed empty, because nothing tested the wiring
between them and no test anywhere referenced `cmdWatch` or `watchLogger`. The
release button's unit tests all passed while the fixture 500'd, because the test
files are TypeScript and the compiler made them supply the dep the `.mjs`
fixture silently lacked. Both now have the coverage that was missing, including
`e2e/dashboard-release.spec.ts` for the button itself.

A property suite generated from the spec caught a third bug before it shipped:
`clearTickStarted` keyed its early return on `nextTickAt`, so a file holding
only an in-flight marker kept it forever, which is exactly the killed-mid-tick
case the function exists for. It shrank to `[{"tickStartedAt":0}]`.

Each claim above was checked against `main` rather than against the PR
description, per the hazard recorded in the 0.16.0 notes.

## [0.21.0] - 2026-08-25

### Added

- **The dashboard shows each ghostrail's log, and when its next tick lands.**
  The cross-ghostrail dashboard could tell you what a ghostrail had run, but
  nothing about what it was doing right now: whether `watch` was alive, when it
  would tick next, or what it printed while ticking. Reading that meant shelling
  into the host and finding the service's output (TJ-1674).

  Each ghostrail's block gains a collapsed "log" row below its run table. The
  row carries a countdown to the next tick ("next tick in Xm Ys") that runs live
  in the page and re-syncs on the normal 10s poll. Expanding it shows the watch
  process's recent output in a scrollable panel, newest lines first, with a
  "load more" link that pages back through older lines rather than loading a
  whole log file into the page.

  A ghostrail that has only ever been run by hand, never under `watch`, reads
  "next tick: unknown" and "no log yet" instead of erroring.

- **The dashboard states which version it is running.** Checking which release a
  fleet was on meant shelling into each host and running `ghostrail --version`
  (TJ-1673). The version now sits next to the dashboard's heading, styled the
  way the page's other secondary metadata is. It is baked into the markup at
  page load rather than fetched by the page's script, so it is there
  immediately. `ghostrail board` is unchanged.

- **Review mode pages through only the runs that need a person.** Review mode
  walked a ghostrail's entire run history, so getting to the PR waiting on you
  meant clicking past every run that needed nothing (TJ-1677).

  A new `needsAction(row)` predicate decides what counts: a PR ready to merge or
  re-review (`done`/`responded`), a triage split waiting for someone to assign a
  sub-issue, anything `blocked` or `failed`, and a fix-loop or respond `noop`,
  which the loop hands to a human by design. Out: a run still in progress, a
  `skipped` run (retried on its own, nothing to do), and a triage `noop`, which
  means triage decided no split was needed and finished normally.

  Prev/Next, the "run X of Y" counter, and `?run=` all operate on the filtered
  list, and a `?run=` naming a run that no longer needs action falls back to the
  newest one that does. Two empty states now instead of one: "no runs yet" when
  the ghostrail has never run, and "nothing needs your attention right now" when
  it has runs but none are waiting on you. `GET /api/runs` is unchanged and
  still returns the whole history; the filter is the review page's own
  presentation rule.

### Fixed

- **Respond had never worked under the container backend.** Neither respond flow
  passed `image` to `provision`, so the container backend fell back to its own
  default of `alpine:3`, which carries no git, no node, and no claude. Every
  respond pass died on the first command it ran (TJ-1680):

  ```
  merge #124: errored: git fetch origin main failed: OCI runtime exec failed:
  exec: "git": executable file not found in $PATH
  ```

  The merge pass died at the fetch; a comment-answering pass would have died at
  the agent step or at `commitAndPush`. It stayed hidden because the fix loop
  passes the image correctly and is the pass people watch, and because nothing
  ran respond on a schedule until TJ-1664. `RespondDeps` gains `image`, set from
  `config.backend.image` in `buildRespondDeps`, and both flows pass it through.
  Triage already did this correctly and is unchanged.

- **A checkbox showed the value it failed to set, until the write came back.**
  The board's run/pause checkbox and the dashboard's watch checkbox let the
  browser's native click stand while the write was in flight, so between the
  click and the response the box showed a value the server had not set and might
  refuse (TJ-1649).

  Both now undo the native flip synchronously in the `change` handler, before the
  request starts, and only show the new value once the server confirms it. While
  the write is outstanding the box reads `indeterminate` and is `disabled`, so a
  mid-flight click looks different from no click at all rather than identical to
  it. On failure it settles back to the value it held before the click, never
  having shown the clicked one. The dashboard's watch checkbox is now disabled
  during the write too, matching the board.

- **`init --update` silently repointed a registry entry at whatever checkout it
  was run from.** Running `init` or `init --update` in a second checkout of an
  already-registered repo moved that ghostrail's registry entry to the new path,
  as a side effect of asking for template changes (TJ-1652). The entry governs
  what `start` runs unattended, which makes moving it a far bigger act than
  anything else `--update` does.

  Auto-repointing is now limited to the case it was written for: an entry that
  has no `repo` identity yet, which is the legacy-registry migration path from
  TJ-1584 and TJ-1632. An entry that already carries an identity matching this
  checkout, at a different path, gets its mismatch reported and the registry left
  untouched. A new `--repoint` flag (with or without `--update`) opts into the
  move explicitly, preserving every other field the entry carries, `watch`
  included.

- **doctor's Linear probe passed while the real query was rejected.** The probe
  sent a stand-in query (`{ viewer { id } }`) that only proved the API key
  authenticated, so it reported `probe:linear-auth` as passing through the whole
  TJ-1660 outage, during which the real eligible-issues query was invalid GraphQL
  and every tick failed (TJ-1662).

  The probe now sends the same document `LinearSource.listEligible` sends every
  tick, scoped to the configured `[source].team`, `[source].project`, and
  `[source].eligible`, with a small `first`, through the same requester the
  Linear source itself uses. A failure carries the response body Linear sent
  (TJ-1661) rather than a bare status. Because the real query needs the
  configured scope, `probe:linear-auth` is now config-dependent: when
  `ghostrail.toml` fails to parse, the check reports `not-run` with the reason
  instead of running with nothing to build a filter from. The GitHub side has no
  equivalent gap; `doctor` has no network probe for GitHub at all, only presence
  and shape checks on `GH_TOKEN`/`GITHUB_TOKEN`, and never promised more.

### Notes

Three of the four fixes above (TJ-1649, TJ-1652, TJ-1662) were written against
an earlier `main` and had gone stale by the time they merged. Two conflicts were
substantive rather than textual, and both are worth recording because they are
the shape stale branches take here:

`init`'s flag handling had gained `--greenroom` and `--register` on `main` while
TJ-1652 was adding `--repoint`, so `registerGhostrail` and `applyTemplateUpdate`
now take an options object rather than a growing tail of positional booleans.
TJ-1652's own tests then failed against the merged tree, correctly: `main` had
added the temp-directory guard (TJ-1654) that skips registration entirely for a
path under the OS temp dir, which is where those fixtures live. They pass
`--register` now, and say why.

Each claim above was checked against `main` rather than against the PR
description, per the hazard recorded in the 0.16.0 notes.

## [0.20.1] - 2026-08-25

### Fixed

- **Attaching to a branch failed whenever the clone never received it.** Every
  respond pass against an open factory PR failed on every tick with
  `git checkout failed: error: pathspec '<branch>' did not match any file(s)
  known to git`, and would have kept failing (TJ-1675).

  `ContainerBackend.provision` clones the repo and then, for `mode: "attach"`,
  checks the branch out. But `git clone` of a local path copies only that
  repo's `refs/heads/*`, not its remote-tracking refs, so a branch the source
  knows only as `origin/<branch>` is absent from the clone entirely. That is
  every factory PR branch on a machine that did not open it, which is the
  ordinary case as soon as a second clone or a second machine exists.

  Attach now fetches the branch from `origin` and checks out `FETCH_HEAD`,
  falling back to a plain local checkout when the fetch fails so an offline or
  remote-less repo still works. The container backend repoints `origin` at the
  real URL before the checkout rather than after, because that is what the
  fetch needs. `local-worktree`'s clone path had the identical hole and now
  shares the same code, in `src/backend/attach.ts`. Attach also works for the
  first time when `repoPath` is a URL rather than a local path.

- **A failed run hid its reason behind an earlier pass's success.** A row could
  read `failed` while displaying the summary of a pass that had genuinely
  succeeded, with the actual error only inside the collapsed detail panel
  (TJ-1676).

  A row's `state`, `summary`, and `error` are now strictly the newest pass's,
  so what is current is never ambiguous. Superseded outcomes are kept rather
  than dropped: `RunRow` gains `outcomes`, every outcome the row has seen,
  oldest first, and both detail panels render the earlier ones under "Earlier
  passes" below the current Error and Comment. A comment an earlier pass posted
  on the PR stays readable instead of vanishing when a later pass fails.

  The board and the dashboard also state the failure reason on the summary
  line, truncated with the full text on hover, rather than only behind a twirl
  that nobody thinks to click.

  This became reachable only when rows started being continued across passes in
  0.19.0 (TJ-1665). Before that each pass had a row of its own and could not
  inherit another's summary.

### Notes

Each claim above was checked against `main` rather than against the PR
description, per the hazard recorded in the 0.16.0 notes.

`RunRow.outcomes` is optional and read through `?? []` on purpose. Rows are
updated in place on disk rather than refolded from their events, so rows written
by earlier versions are real and do not carry the field; declaring it required
would have been a lie the type system believed.

## [0.20.0] - 2026-08-25

### Added

- **A failing item backs off, and eventually stops being claimed at all.** An
  outcome of `failed` reset the item to exactly the state that made it eligible,
  and eligibility is a tracker query with no memory, so an item that could not
  succeed was retried every tick, forever, at the full price of a real agent run
  each time (TJ-1573).

  Discovery now reads the run store's own history for each eligible item before
  claiming it. The history was already there, keyed by item id; nobody consulted
  it. An item's next attempt is pushed out exponentially from its last failure
  (`retry_backoff`, default `"10m"`, doubling per failure in the streak, capped
  at `retry_backoff_cap`, default `"4h"`), and the tick interval is a natural
  floor under that since discovery runs once per tick.

  Failures are counted by kind against separate allowances: `max_failures`
  (default 3) for persistent ones (a red gate, or the agent itself reporting
  failure) and `max_transient_failures` (default 5) for transient ones (a
  provisioning error, an agent timeout). Separate on purpose, so a run of flakes
  cannot spend the allowance a genuine dead end needs, and a dead end cannot hide
  behind an allowance meant for flakes.

  Once either allowance is exhausted the item is claimed just long enough to
  comment why and hand it to a human, reusing the same claim plus
  `reassignToHuman` pair `blocked` and `noop` already use. No agent run, no gate,
  no cost. It is recorded as its own run with state `abandoned`, so the board and
  the dashboard show what happened rather than an item that simply stopped
  moving. Because that row is not `failed`, it ends the streak: if a human sends
  the item back into the pool later, the count starts clean.

  Backward compatible in both directions. The history reader is optional, and
  without it every eligible item is claimed exactly as before. All four
  guardrails are optional with the defaults above.

- **Review mode on the dashboard, and a merge button that does not need GitHub.**
  The dashboard could show five runs per ghostrail in a summary table with a
  twirl-down panel, which is the wrong shape for going through a ghostrail's
  history one run at a time (TJ-1657).

  Each ghostrail's header line gains a "review" link to `/review?path=<path>`, a
  page that shows one run's full detail with Prev/Next over that ghostrail's
  whole run history, not just the summary table's slice. It is scoped to one
  ghostrail and never mixes runs from more than one. `GET /api/runs?path=<path>`
  backs it with the unsliced list, and the URL's `run=` always names the run on
  screen, so a particular run can be linked to.

  Both the review page and the main dashboard's twirl-down panel gain a "resolve
  conflicts and merge" button. It posts a comment on the run's PR carrying the
  trigger phrase, worded the way a human typing the instruction would word it and
  deliberately carrying no ghostrail marker, so the next `respond` or `watch`
  tick reads it as fresh human feedback and does the real work through the
  existing merge flow. The button says the comment was posted, never that a merge
  happened, because at that moment none has.

- **A repo's config and prompts can live entirely outside the repo.** `init`
  scaffolded `ghostrail.toml` and `prompts/*.md` into the repo it configures,
  which for a public repo puts the factory's prompts and possibly a Linear team
  or project into a public `git log` forever (TJ-1594).

  `ghostrail init <template> --greenroom [<path>]` scaffolds into an external
  directory instead and writes a `.ghostrail-config` pointer file at the repo
  root naming it. `<path>` defaults to `<global config dir>/greenroom/<repo
  key>`, the same identity-derived key the state directory already uses, so a
  bare `--greenroom` needs no path. Run on a repo already set up the plain way,
  it converts in place: the repo's own copies are removed once they are safely
  scaffolded elsewhere.

  `run`, `watch`, `respond`, `triage`, `ls`, and `start` follow that pointer when
  the repo has no `ghostrail.toml` of its own, so a greenroomed repo needs no
  extra flags and `ghostrail ls` reports it correctly. An explicit `--config`
  still wins outright. Because no backend carries untracked host files into a
  fresh workspace, the prompt is read from the host greenroom directory whenever
  the config in use was found outside the repo. A repo not using a greenroom sees
  no change.

### Fixed

- **`init` registered a scratch scaffold as a permanent, watched ghostrail.**
  `registerGhostrail` resolved whatever path it was handed and registered it,
  with no opinion about where that path was. Since `watch` defaults to true and,
  for a repo with no usable remote, the path *is* the identity, trying `init` out
  in a scratch directory left behind a registry entry and a service unit pointed
  at a directory that was about to vanish. One day of experimenting took one
  development machine's registry from two real ghostrails to seven (TJ-1654).

  The registry write is now skipped when the target looks like a temp directory,
  and said plainly rather than silently, with `--register` to force it anyway.
  Scaffolding itself is unchanged: only the registry write is declined. The check
  (`src/global/tempdir.ts`) resolves both the path and the candidate roots
  (`$TMPDIR`, `/tmp`, `/var/tmp`) through symlinks and compares by path
  component, so `/tmp/foobar` is never mistaken for a child of `/tmp/foo`.

### Notes

0.19.0 merged to `main` but its `v0.19.0` tag was never pushed, and the tag is
what publishes, so 0.19.0 never reached npm. npm goes from 0.18.0 to this
release, which carries everything in the 0.19.0 entry as well.

The review mode, greenroom, and `init` entries above describe changes that
merged before the 0.19.0 entry was written and were documented in no release at
all. They are recorded here rather than left out, since this is the release that
ships them.

TJ-1573's branch was cut at 0.15.1 and came forward across four releases, which
surfaced two things neither side could have known about alone. A give-up row's
`claimed` event carried no `url`, so the one row a human most wants to open
would have shown its item id as plain text while every other row links to the
tracker. And `abandoned` was a run state the board and both dashboard pages had
no style for, since it did not exist when their state colors were written; it
now reads amber alongside `blocked`, which carries the same "a human has this
now" meaning.

## [0.19.0] - 2026-08-25

### Added

- **`watch` runs the whole factory, not just the fix queue.** `ghostrail start`
  installs a service that runs `watch`, and `watch` ticked the fix queue and
  nothing else. Respond and triage each needed their own schedule, which nothing
  provided, so on a machine set up the documented way they never ran at all: a
  review comment was never folded back into its branch, a `resolve conflicts and
  merge` comment was never acted on, and the triage queue never moved (TJ-1664).

  One loop still, one `--interval`, one pause control, one global lock. Each tick
  runs the fix queue, then any other pass that is due, one at a time. Sequential
  on purpose: the fix loop and triage take the same lock, so running them
  together would mean one of them logging "another tick holds the lock" on most
  ticks instead of doing its work.

  `[respond].every` (default `"5m"`) and `[triage].every` (default `"30m"`) set
  each pass's own interval, and either accepts `"off"` to leave a pass out of the
  watch loop while keeping the command usable by hand. A pass is scheduled only
  when its config section is present, so a config with neither is unchanged. A
  pass that has never run is due immediately, which is what picks up work left
  waiting while the machine was off. A pass that throws is logged, does not stop
  the other passes, and still stamps its last-run time, so a pass that fails fast
  cannot spend money in a retry loop.

- **Triage passes appear on the board and the dashboard.** `src/triage/` emitted
  no run events at all, so a pass that decomposed an issue and created sub-issues
  left no trace on either surface: no row while it ran, no record of what it
  cost, no sign when it failed (TJ-1666).

  It now emits `claimed`, `provisioned`, `agent_finished`, and `outcome`, one row
  per triaged item. No `pr_opened`, since it opens none, and no `gate_step`, since
  it runs no gate. The `claimed` event sets `kind: "triage"`, the first use of a
  `RunRow` field that existed and was set by nobody; both detail panels already
  render it, so a triage row is labelled without a renderer change. The fix loop
  still sets no kind, so every row already in a store keeps its meaning. The
  outcome's summary names what the split produced, because a triage row has no PR
  link to speak for it.

### Changed

- **A respond pass continues the row its item already has.** Respond took a fresh
  run id per pass, and a row is a fold over one run id's events, so a PR through
  three rounds of review feedback read as four unrelated runs sitting beside each
  other, one of which happened to have opened the PR (TJ-1665).

  It now reuses the run id of the row whose `prNumber` matches and emits only what
  adds information. It deliberately never re-emits `claimed` onto an existing row,
  which would overwrite the row's real item id and title with respond's own
  (`PR-123`, `respond to PR #123`) and lose the identity of the item the row is
  about. With no row to continue (a PR opened by hand, or one whose run predates
  the store) it mints an id and emits the full sequence, so respond is never
  invisible. The row's `kind` is left alone: the row still belongs to the pass
  that created it, and the `responded` state is what says respond touched it.

  This revises a decision 0.18.0 shipped one release ago. The conflict-resolving
  merge pass took its own run id and its own `PR-<n>-merge` item id to stay
  distinct from the comment-answering pass on the same PR. A row per pass is what
  this change exists to undo, and resolving conflicts before a merge is the last
  thing that happens to an item rather than a separate item, so it continues the
  row too. The `PR-<n>-merge` item id is still set when that pass has to create a
  row.

- **A run row's cost is the item's total, not its last agent run's.** Applying an
  `agent_finished` event overwrote `costUsd`, `tokensIn`, and `tokensOut`. On a
  continued row that meant a respond pass's cost replacing the fix run's. They
  accumulate now. This is a no-op for every row written until today, since a
  fix-loop or triage run emits exactly one such event, and on a continued row it
  makes the field mean what it always should have.

  Respond also emits `agent_finished` at all now, which it never did, so a
  respond pass no longer runs an agent and spends money that shows up nowhere.

### Fixed

- **Respond acted on the Linear bot's linkback comments.** A comment was ignored
  only if it carried ghostrail's hidden marker or its author was in
  `GHOSTRAIL_SELF_LOGINS`, an environment variable read in exactly one place,
  with no config key, no default, no validation, and no mention in any
  documentation (TJ-1667).

  The Linear GitHub integration posts a linkback comment on every factory PR
  whose body is the issue's own description. It carries no marker and matched no
  default, so respond read it as a human asking for work and handed the agent the
  issue description as if it were review feedback, once per open PR. Every
  Linear-backed factory hit this on its first respond pass. Left unfixed, the
  scheduling change above would have done it unattended, on a timer.

  The ignore list is now the union of the source kind's built-in bots, the new
  `[respond].ignore_authors` config key, and the environment variable, which keeps
  working. A `linear` source ignores `linear` whether or not anyone configures it,
  and the union only ever adds, so nothing can un-ignore a built-in. `ghostrail
  init` seeds the key in both templates, and it is documented in the README config
  reference, `docs/index.md`, and the example config. `ghostrail doctor` gains a
  `respond:ignore-authors` check that warns when open factory PRs carry comments
  respond would act on, naming the authors, since the fix is to add exactly those
  logins.

### Notes

Each claim above was checked against `main` rather than against the PR
description, per the hazard recorded in the 0.16.0 notes. One was corrected while
writing: the triage `kind` needs no renderer change, because the board and the
dashboard detail panels already render `RunRow.kind` when a row carries one.

The units added here were tested through testbotpro by clean subagents that never
saw the implementation, in adversarial and seeded property mode. No candidate bug
survived triage. One property failed and was triaged as a test defect rather than
a code defect: it asserted `duePasses` never mutates its input via
`structuredClone` plus `toStrictEqual`, and fast-check yields null-prototype
objects while `structuredClone` returns one carrying `Object.prototype`, so the
two differ on the prototype before the function under test is called at all.

## [0.18.0] - 2026-08-24

### Added

- **A `respond` pass is visible while it runs.** `ghostrail respond` never wrote
  to the run store at all, so answering review comments left no trace on either
  `ghostrail board` or the cross-ghostrail dashboard: not while it ran, not once
  it finished. A factory could be busy for twenty minutes on a PR and look idle
  the whole time (TJ-1653).

  It now emits the same `claimed`/`pr_opened`/`outcome` events the fix loop
  does, so a respond pass gets its own row on both surfaces. The states are
  deliberately its own (`responded`, `blocked`, `noop`, `failed`) rather than
  the fix loop's `done`, so the two read differently at a glance. The
  conflict-resolving merge pass emits them too, under its own
  `PR-<n>-merge` item id: it provisions a workspace and runs an agent exactly
  like the comment-answering pass, and it is the longest pass the factory runs,
  so leaving it out would have left the biggest gap open.

  No event is recorded for the common no-op poll. Most PRs on most ticks have no
  fresh comments, and claiming a row for each would flood the store with runs
  that never provisioned anything. Recording stays best-effort throughout: a
  store that is briefly unwritable costs a row, not a result.

- **Tracker ids on the board and the dashboard are links.** `RunEvent`'s
  `claimed` variant and `RunRow` gained a `url`, set from the work item in the
  fix loop and from the PR in a respond pass, and both pages render the Item
  cell and the detail panel's Item line as a link when the row carries one. It
  is generic over what the URL points at: a fix-loop row links to the tracker
  issue, a respond row to the PR. A run with no URL stays plain text.

- **The board's summary table shows live PR state.** A run whose PR has merged
  said `done`, which is the run's own outcome and not what an operator scanning
  the table wants to know. Once the PR resolves to `merged` or `closed` the
  State cell says that instead, without the row being expanded. The detail
  panel's "PR state" line is unchanged.

  The board polls PR status for every visible row with a PR on its existing 5s
  cycle, not only expanded ones. Rows already known `merged` or `closed` are
  skipped: those are terminal, and re-fetching them forever would turn each
  refresh's cost into "however many PRs this repo has ever had." The dashboard's
  summary table deliberately keeps showing the run's own state; it has no
  `GitHost` wired in per registered repo.

### Fixed

- **Every link the board and dashboard render opens in a new tab.** Clicking a
  PR, a CI check, an artifact, or a tracker id navigated the board away from
  itself, and getting back meant the browser's back button. All of them now
  carry `target="_blank"`, with `rel="noopener noreferrer"` alongside every one:
  a `target="_blank"` link without it lets the opened page's script reach
  `window.opener` and repoint the ghostrail's own tab (TJ-1653).

- **A running run's detail panel ended with a dangling "finished".** The panel
  appended `finished ` and then the run's finish time, which for a run still in
  flight is nothing at all, so the line trailed off mid-sentence on exactly the
  runs an operator is most likely watching. A run with no finish time now says
  "still running" (TJ-1650).

## [0.17.1] - 2026-08-24

### Fixed

- **The eligible-issues query was invalid GraphQL, so every Linear tick failed.**
  `ELIGIBLE_ISSUES_QUERY` asked `Issue.inverseRelations` for a `filter`
  argument. Linear's schema gives that connection paging arguments and no
  filter, so the document failed validation and the whole tick returned
  `Linear HTTP 400` before it ever looked at the queue. No Linear-backed factory
  picked up an issue on 0.16.0 or 0.17.0 (TJ-1660).

  The connection is now fetched unfiltered, each relation node carries its
  `type`, and the `blocks` ones are selected from the response. Strictly: a node
  that does not say it is a `blocks` relation is not treated as one, so a
  `related` or `duplicate` issue cannot stall an item.

  Two things let this ship. Every Linear test fakes the requester, so a document
  was only ever checked against a payload written to match it, which is
  circular. And a failed request threw away the server's explanation. Both are
  fixed below.

- **Linear HTTP errors now say what went wrong.** A non-ok response threw
  `Linear HTTP <status>` and discarded the body, where Linear had put the actual
  reason (for a validation failure, the exact field and argument at fault).
  Watching a factory fail every five minutes told an operator a number and
  nothing else. The status and the server's explanation are both in the message
  now, truncated so an HTML error page cannot flood a log that repeats every
  tick (TJ-1661).

  When the body is a GraphQL error envelope, the `message` fields are lifted out
  of it. Linear escapes the inner quotes of the sentence that names the broken
  field and wraps it in `locations` and `extensions`, so pasting the body in raw
  put the useful part behind noise and inside the truncation.

- **An empty `errors` array on a 200 is no longer an error.** The guard tested
  for the key's presence, so a response carrying `errors: []` threw an error
  whose entire content was `[]`. The GraphQL spec says the entry should be
  absent when nothing was raised, but a server that sends an empty array is
  describing a success.

### Added

- **Every Linear document is checked against Linear's real schema.**
  `scripts/linear-schema-snapshot.mjs` introspects the live API, validates every
  document in `LINEAR_DOCUMENTS`, and writes the slice it uses to
  `test/fixtures/linear-schema.graphql`. The suite validates against that
  snapshot offline, so a query Linear would reject fails in `pnpm test:unit`
  instead of in production. Regenerate it when you add or change a document:

  ```
  pnpm build && LINEAR_API_KEY=... pnpm schema:linear
  ```

## [0.17.0] - 2026-08-24

### Added

- **"Resolve conflicts and merge" as a comment command.** Concurrency (TJ-1588)
  makes it ordinary for several factory PRs to be open against one base branch,
  each branched before the others landed, so the moment one merges the rest are
  behind and GitHub calls them conflicting. Nothing resolved that: a human
  pulled each branch, merged by hand, and pushed.

  `auto_merge` is not the answer and stays `false`. It is a standing, repo-wide
  switch, where what was missing is a per-PR instruction issued by a human at
  the moment they decide: leave a comment containing "resolve conflicts and
  merge" and the respond pass does exactly that for that one PR.

  It is a plain case-insensitive substring, not an `@mention` or a slash
  command, so it reads the same in a GitHub PR comment and a Linear comment.
  Ghostrail posts through a personal or app token rather than a mentionable bot
  identity, and its comments arrive from either source, so a literal phrase is
  the only trigger that works in both. The usual watermark and self-author
  filtering decides whether the comment is new, so an old or already-answered
  command does not re-fire.

- **Managed and editable regions in prompts.** A prompt was one blob with one
  hash, so a single reworded sentence forfeited every later template
  improvement to that file, forever. `init --update` could only name what a
  customized prompt was missing and leave a human to place it.

  Templates now mark the text ghostrail owns:

  ```markdown
  <!-- ghostrail:managed id="result-contract" -->
  ```

  Each region is hashed independently, so `--update` rewrites the ones the repo
  never touched and leaves every editable byte alone. That is a real merge, and
  it needs no baseline content: ghostrail owns the region outright, so what it
  currently says is irrelevant to producing what it should say.

  A region the repo did edit is left alone and reported, never overwritten, and
  deliberately not re-recorded, so it keeps being reported rather than looking
  like a baseline the next run would silently clobber. A region the template
  adds is inserted, anchored on the regions the repo still shares with the
  template, which is how a section added upstream reaches a repo that rewrote
  the prose around it.

  The markers are HTML comments so they cannot read as instructions to the
  agent consuming the prompt. The split is drawn at contract versus voice: the
  placeholder block, the `.ghostrail/comments.md` section, the `result.json`
  shapes and the sentence defining `type` are managed; the role framing, the
  "what to do" steps, and the guidance on how to write `summary` and `testPlan`
  stay editable.

  A prompt with no markers behaves exactly as before, with no new output and no
  writes. Adopting regions is an opt-in guided pass documented in the skill,
  and it converges incrementally: once one region matches, the file has
  baselines, and a section the template added is placed on the next run.

### Changed

- **The template now explains which conventional-commit type to pick.** The
  `type` sentence in the code template's result contract carried no guidance;
  ghostrail's own copy had grown the hint locally. Since that sentence is
  managed text, keeping it local would have meant reporting that region as
  edited forever, so it moved upstream instead. Repos on regions receive it on
  their next `--update`.


- **Browser tests for the board page.** TJ-1642 put Playwright in the repo and
  covered the dashboard; the per-repo board, which is where the twirl-down
  detail actually shipped, still had none. It also carries behavior the
  dashboard does not have at all: a stats strip, a run/pause checkbox that is
  the board's one write route, and per-run detail fetched lazily when a row is
  expanded rather than rendered from the listing.

  Twenty-three specs now cover it, including the stats strip's real numbers, a
  run with no recorded state showing as in progress, the artifact link actually
  returning the artifact's bytes, and the checkbox leaving its value alone when
  the board cannot change the flag. That last one runs against a second fixture
  board built without a control, which is a documented configuration rather
  than a contrivance: a board that cannot reach the flag reports the ghostrail
  as running and refuses to change it.

  Both fixtures now boot from one process. Two `webServer` entries start
  concurrently and only one can own the build, so the other would race `tsc`
  and import a half-written `dist`.

## [0.16.0] - 2026-08-24

### Added

- **Browser tests for the dashboard page.** The board and the dashboard both
  ship as one inline HTML string with all their behavior in a single script
  block, so nothing about them was importable and neither had ever been driven
  in a browser. Playwright now does, covering what a DOM stub cannot reach:
  real click handling, the twirl opening and closing, several rows expanded at
  once across ghostrails, CI status moving from running to concluded on the
  page's own poll with no reload, expanded rows surviving that poll, run text
  rendering as text, and a session finishing with no uncaught error and no
  failed request.

  The specs run against a fixture that boots the real dashboard over fixed
  data and stubs only the registry, the run stores, and the PR lookup, so
  `pnpm test:e2e` needs no `gh`, no GitHub credentials, and no ghostrails
  registered. The server is built before it boots, so a spec cannot pass
  against a stale `dist`.

- **Run detail on the cross-ghostrail dashboard.** TJ-1565 asked for this on the
  individual boards *and* the all-ghostrails board, and only the boards got it,
  so the surface `ghostrail start` actually leaves running still showed each run
  as one line of a bullet list.

  Every ghostrail now gets the same summary table the board has, and every row
  twirls open into the same detail: item and branch, backend, cost and tokens,
  each gate step with its result and duration, the error text, the completion
  comment ghostrail posted back to the tracker, the PR, and the artifacts. Runs
  that opened a PR also carry its live GitHub state, so you can see CI queued,
  running, or concluded, and the merge time once it lands. It refreshes on the
  page's existing 10s poll, so a check reaching a conclusion appears without a
  reload, and everything with a link is a link.

  The dashboard spans repos, so it resolves each ghostrail's repo separately
  from the registry: one dashboard shows CI for several repos, and a ghostrail
  whose repo `gh` cannot resolve reports unknown status without affecting any
  other row. A machine with no `gh` and no credentials serves the whole
  dashboard exactly as before, with PR status reported as unavailable.

### Security

- **The board's artifact route could read any file the server could open.**
  `GET /api/artifacts/:hash` passed its path segment to the store, which joins
  it onto the artifacts directory, and nothing checked that it was a hash.
  Percent-encoding hid it: `..%2F..%2F..%2Fetc%2Fpasswd` stays one path segment
  until it is decoded, one line before the join, so a request could walk out of
  the state directory and the route returned the bytes.

  Loopback and the token blunted this but neither is a fix, since the board can
  be bound non-loopback on purpose and there is no token in the way on loopback
  at all. An artifact hash is a sha256 digest and only ever that, so anything
  else is now refused before it reaches a store, which also covers the
  dashboard's new artifact route.

## [0.15.2] - 2026-08-23

### Fixed

- **`init` stops telling you to install a skill you already have.** The
  `next:` hint after a plain `ghostrail init` recommended `ghostrail skill`
  unconditionally, so a repeat `init` repeated advice already followed. It now
  checks, reusing what `ghostrail skill --check` reports on, and falls back to
  the original two-line hint if that check cannot run (TJ-1471, #94).

- **The `/ghostrail` skill no longer risks starting a run during `customize`**
  (TJ-1503, #92). Documentation only.

- **The dashboard showed no runs for a ghostrail registered before 0.15.0.** The
  runs existed; it was reading an empty directory.

  A run resolves its state directory from the repo, at run time, from
  `[factory].source` or the checkout's origin. The dashboard derived it from the
  registry instead, and an entry written before repo identities has no `repo`,
  so it fell back to the path and keyed a directory nothing ever writes to. Two
  callers, two answers, one of them empty.

  Both now ask the same resolver, with the registry's identity used only as a
  fast path when it is already there. A repo with no remote still resolves, to
  the directory a run would pick for it.

  This is the failure the whole one-ghostrail-per-repo change existed to remove,
  reappearing inside the fix for it: two places disagreeing about what
  identifies a ghostrail. The test that would have caught it now exists, and it
  asserts the thing that actually matters, that the two callers agree, rather
  than that the function works.

- **`self-update` blamed a split install for a stale npm cache.** It resolved
  0.15.1, installed 0.15.0, saw the version had not changed, and reported the
  one cause it knew about, printing two install paths that *agreed* directly
  above a line saying they might not. That sent an operator looking for a second
  node install that did not exist.

  Nothing was misinstalled. `npm view` reads the registry while `npm install`
  may resolve the moving `latest` tag from a cached packument, so for a few
  minutes after a release the two disagree and npm reinstalls the version
  already present, exiting 0.

  `self-update` now installs the exact version it resolved rather than the tag,
  which closes that window: a stale cache produces a real npm error instead of a
  silent no-op. And when the version still does not change, the explanation
  follows the evidence. Two paths under one install prefix means the
  split-install answer is disproved, so it says what was expected against what
  landed and gives the exact-version command that gets through. Two paths under
  different prefixes still get the original message, now stated rather than
  hedged.

  The prefix comparison is the part worth knowing: npm's global root and its bin
  directory are siblings, `<prefix>/lib/node_modules` against
  `<prefix>/bin/ghostrail`, so a check for the binary living *under* the root
  would call every healthy install a split one.

## [0.15.1] - 2026-08-23

### Fixed

- **`init --update` duplicated a ghostrail registered before 0.15.0.** Looking a
  repo up by its identity can never match an entry that has none, so
  registration appended instead of adopting: one repo, two entries, two service
  units. The bug 0.15.0 removed, arriving by way of the upgrade rather than a
  second clone.

  Registration now falls back to matching by path, and for a legacy entry at
  another checkout of the same repo it resolves that checkout's origin, so the
  match holds wherever you run `init` from. A hit is upgraded in place, keeping
  its name, its date, and its `watch` flag: re-registering must never switch a
  ghostrail back on that you deliberately turned off.

  `init --update` is now the migration rather than the one command to avoid.
  Nothing else needed it: the state move and the managed clone key off an
  identity computed at run time and never read the registry.

## [0.15.0] - 2026-08-23

### Changed

- **The templates are named `code` and `content`**, not `code-local` and
  `content-loop` (TJ-1543). `ghostrail init code-local` no longer resolves;
  `ghostrail init code` does. An existing repo is unaffected: the template name
  is only read when scaffolding.

- **The run store is behind a port**, so a repo's history can eventually live
  somewhere other than this machine.

  The write side was already abstract: the loop emits into an `EventSink`. The
  read side was the concrete `FileStore`, which is what tied the board and the
  dashboard to one implementation and one host. `RunStore` covers both, and
  `FileStore` implements it unchanged.

  Extracting it surfaced the coupling it was meant to remove: the board reached
  through the store to its `dir` to read and write the pause flag, which works
  exactly as long as every store is a directory. The flag now has its own port,
  and a board given no way to reach it reports the ghostrail as running and
  refuses to change it, rather than claiming a pause it did not perform.

  No remote implementation ships here, on purpose. What the remote should be,
  and how an append-only event log behaves on storage that cannot append, are
  open questions in TJ-1589. Guessing at them would bake an answer into the
  shape of the interface, which is the one thing this change exists to avoid.


- **`run` and `start` say what raising `concurrency` will cost**, on the backend
  you actually have, instead of leaving it to be discovered.

  Not a gate. Six concurrent `git worktree add -B` calls against one repo were
  tried before any of this was built, and all six succeeded: git is not the
  constraint, so refusing would be the tool overruling someone who knows their
  own setup.

  What concurrent `local-worktree` runs really share is tool caches (one
  pnpm or cargo store for every gate at once) and the machine (N agents plus N
  gate runs). The warning names those, and points at the container backend,
  which gives each run its own filesystem.

  It names a shared git object store only when `managed_checkout` is off, since
  the managed clone removed that hazard. A warning describing something the
  operator already turned off costs trust in every other warning.

  Said once per process rather than once per tick, so `watch` does not repeat it
  every interval, and said at `start` too, because that is where someone
  configures a ghostrail and can still change their mind cheaply.

### Fixed

- **Deleting your checkout broke its ghostrail**, and your own git work shared
  an object store with every run in flight. `local-worktree` made its worktrees
  from your clone, so its unit stayed enabled pointing at a directory that was
  gone, and a `git gc` or a branch cleanup reached into a live run's workspace.

  It now makes them from a bare clone ghostrail keeps in the repo's state
  directory, fetched before each run so a run branches from a current base.
  Bare on purpose: nothing is ever checked out there, which is also what lets
  the base ref move after a fetch while worktrees are live.

  Falls back rather than failing, every time. A repo with no remote has nothing
  to clone and keeps using its checkout; a clone that cannot be made or fetched
  leaves the old behavior in place and says why. Neither is worth refusing to
  run over.

  `[backend].managed_checkout = false` keeps the old behavior for anyone who
  would rather not spend the disk. Backends that already clone per run ignore it.

- **Two checkouts of one repo shared a ghostrail but not its state.** Phase 1
  made them one entry in the registry; they were still two on disk, because the
  run store, lock, pause flag, and respond watermarks all lived in a `.factory`
  inside each checkout.

  So the tick lock was per-directory and serialized nothing, `max_cost_usd_per_run`
  gave every clone its own ceiling, history split across whichever checkout ran
  it, and deleting a clone destroyed that half of the record.

  State now lives in `$XDG_STATE_HOME/ghostrail/repos/<repo>/`, keyed by the
  repo's identity. One lock per repo is what actually stops two clones running
  overlapping ticks. `GHOSTRAIL_HOME` still wins, as it does for the config dir.

  An existing `.factory` is carried over the first time a command runs against
  that repo. It is **copied, never moved**, and the original is left where you
  can see it: a move that half succeeds loses a history that exists nowhere
  else, and a stale directory costs one line of output. Two checkouts that each
  have one are reported rather than merged, because deciding which history is
  the real one is not a call to make on someone's behalf.

- **A repo checked out twice became two ghostrails.** Running `ghostrail init`
  in a second clone of a repo that already had one produced a second registry
  entry, a second service unit, and a second watcher polling the same tracker
  query against the same GitHub repo. The two raced each other for the same
  items, and every lost race cost a full agent run.

  A ghostrail is now keyed on its repo rather than on the directory it was set
  up from. Every spelling of one remote collapses to one identity, so the ssh
  and https forms, with or without `.git` or a default port, and in any letter
  case, are the same repo:

  ```
  git@github.com:owner/repo.git   ->  github.com/owner/repo
  https://github.com/Owner/Repo   ->  github.com/owner/repo
  ```

  `init` in a second checkout now says the repo already has a ghostrail and
  points it at the newer checkout. One repo gets one unit, from any checkout,
  and a unit left behind under an older name is retired rather than left
  enabled beside its replacement.

  A repo with no usable remote keeps its path as its identity, marked `local:`
  so it is visibly path-keyed rather than silently so.

  A registry written before this loads unchanged and keeps its existing unit
  name. Nothing is rewritten until something else causes a write.

  This does not yet move the run store, lock, or watermarks out of the checkout,
  so two clones are one ghostrail in the registry and still two on disk. That is
  the next phase.

## [0.14.0] - 2026-08-22

### Added

- **Run detail on the board.** Each row in the run table twirls open into a
  panel with the item, the branch, cost and tokens, per-gate-step results, the
  comment ghostrail posted back to the tracker, and every artifact as a link.

  The summary was already being computed on each outcome and then discarded; it
  now reaches the stored row, so the panel can show what the run actually said
  rather than only that it finished.

  For a run that opened a PR, the panel polls `/api/runs/:id/pr-status`, backed
  by a new `GitHost.getPrStatus`, and shows live open/merged state and CI check
  status with links to GitHub, on the same refresh as the rest of the page. When
  `gh` is missing or unauthenticated the route reports itself unavailable and
  the board serves everything else normally, so an unauthenticated machine loses
  one panel rather than the dashboard.

## [0.13.0] - 2026-08-22

### Added

- **A pause switch on the board.** `ghostrail board` was read-only, so the only
  way to stop a `ghostrail watch` loop was to send it a signal on the machine it
  runs on, and the page could not even show whether it was running. Its
  checkbox now stops and starts that ghostrail's loop.

  Stopping is graceful: the tick already in flight finishes, no new one starts,
  and the loop idles until it is switched back on. The two processes coordinate
  through a `control.json` in the same `<repo>/.factory` directory the run store
  and the tick lock already share, so this needs no socket and no IPC. A
  ghostrail whose control file is absent, unreadable, or malformed is running,
  which is exactly how every loop behaved before the file existed.

### Fixed

- **`max_cost_usd_per_run` enforced nothing.** It was declared, parsed,
  documented, and read by nothing, so a tick had no spending ceiling at all. It
  could not have had one: cost was never captured either. `claude` reports
  `total_cost_usd` in the same envelope ghostrail already parsed for the result
  field, `AgentOutcome` had nowhere to put it, and `agent_finished` was emitted
  without it despite the event declaring the field.

  Cost now flows from the envelope to the run row, and a tick stops claiming
  once it reaches the cap. The check happens **before the claim**, so an item
  over the ceiling is left in Todo rather than claimed and then reset. That also
  means the cap bounds what is *started*: with concurrency above 1, items
  already running can carry the total past it.

  A run that reports no cost is charged `budget_usd_per_item` rather than
  nothing, and the tick says how many were charged that way. Charging zero would
  let an agent that reports nothing silently switch the cap off, which is worse
  than not having one, because you would believe it was there.

- **`respond` handled PRs one at a time**, ignoring `concurrency`, which `run`
  and `triage` have always honored. It now uses the same guardrail.

  Two things had to be true first. A PR whose host lookup threw took down the
  whole pass, which was survivable sequentially and is not when siblings are in
  flight, so a failure is now one failed result. And `FileWatermarkStore` wrote
  by read-modify-write over the whole map, so two overlapping writes lost one of
  the watermarks and those comments would be answered twice; writes are now
  serialized.

- **The example config did not load.** `source.team` is required for linear and
  the file omitted it, so following its own "copy to `ghostrail.toml`" produced
  an error about a key the example never mentioned.

### Changed

- **`concurrency` is documented where you would look for it.** The example
  config's `[guardrails]` block says "all optional; defaults shown" and did not
  show it, and neither template mentioned it, so a fully implemented feature was
  invisible and every factory ran one item at a time without anything saying
  that was a choice. Both now carry it, with a note that `max_items_per_run`
  still bounds the tick and that spend scales with it. A test holds the example
  to its own promise.

## [0.12.2] - 2026-08-22

### Changed

- **`self-update` says which thing each line is about.** The command updates two
  separate things, the CLI and the agent skills, and printed both as one
  undifferentiated stream. So `already up to date` (the skills' status) landed
  directly under `updated 0.7.2 -> 0.7.3` (the CLI's), with nothing saying which
  one it described, and the obvious reading was that it contradicted the line
  above it.

  The output now has a `ghostrail:` section and a `skills:` section, each with
  its statuses indented under it. Every status line, success or failure, sits in
  the section it belongs to.

### Fixed

- **One failed run wedged an item forever.** A factory branch name is derived
  from the item id, so every attempt at an item reuses it. Provisioning created
  the branch before the agent ran, and teardown removed the worktree without
  removing the branch, so any failure after provisioning left one behind. Every
  later tick then died on `fatal: a branch named '...' already exists`, claiming
  the item and resetting it five minutes apart, never reaching the agent and
  never even writing a failure comment. Only deleting the branch by hand broke
  the loop.

  The local-worktree backend now provisions with `git worktree add -B`
  ("create or reset a branch") instead of `-b` ("create a new branch"), which is
  what the clone path has always done with `checkout -B`. A retry starts from
  the base branch, not from wherever the abandoned attempt left off.

  Resetting is safe for a stronger reason than the remote case: a leftover
  factory branch holds at most a commit that was never pushed and that nobody
  has seen. Git still refuses a branch checked out in another worktree, which is
  wanted, since a concurrent run owns it.

## [0.12.1] - 2026-08-22

### Fixed

- **A ghostrail running as a service could not find the tools it spawns.** Every
  tick failed with `claude exited 127: spawn claude ENOENT` before doing any
  work, and the issue it had claimed rolled straight back to Todo.

  The generated unit carried no `Environment=PATH=`, so the service ran with the
  service manager's PATH: `/usr/bin` and friends. `claude` lives in
  `~/.local/bin` and an nvm node lives under `~/.nvm`, so a bare `claude` was
  never going to resolve. The gate commands would have failed the same way one
  step later.

  `start` now captures the PATH of the shell that ran it and writes it into the
  unit. Capturing the shell's own PATH is the point: it is the environment you
  have already proven `ghostrail run` works in, and a gate command is arbitrary,
  so listing the tools we happen to know about would have fixed `claude` and
  left `cargo` broken in exactly the same way.

  Empty and relative entries are dropped, since both mean the working directory
  to a PATH lookup and that directory is a repo an agent is actively writing to.
  Entries carrying a quote, backslash, or newline are dropped rather than
  half-escaped. `%` is doubled, because systemd expands specifiers in
  `Environment=` values.

  The PATH is a snapshot. An nvm version bump moves the node bin dir and the
  unit keeps pointing at the old one until `start` runs again, the same tradeoff
  the absolute `ExecStart` already makes.

## [0.12.0] - 2026-08-22

Reach the dashboard from another machine, on purpose.

### Added

- **`ghostrail start --dashboard-bind`, `--dashboard-port`, and
  `--dashboard-token`.** The dashboard unit hardcoded `--bind 127.0.0.1`, so it
  was reachable only from the machine running it. That was by design and is now
  a choice you make.

  A non-loopback bind needs a token, and `start` says so before it writes
  anything rather than leaving you to find out from `journalctl` why the service
  crash-loops. `--dashboard-no-token` is the deliberate way past that, matching
  `ghostrail dashboard --no-token`; it warns every time, because the unit
  outlives the command and nothing later in its life says the dashboard is open.
  A token wins over the opt-out whatever the order.

  The flag is only written into the unit for a non-loopback bind. On loopback it
  would change nothing today and sit there waiting for someone to hand-edit the
  bind, at which point it quietly means "serve this to the network
  unauthenticated".

### Fixed

- **The dashboard refused nothing.** `ghostrail board` has always required a
  token to bind off loopback. The dashboard never inherited that, so the surface
  that can *write* allowed what the read-only one refuses. `POST /api/watch`
  changes which ghostrails run, so it is now the stricter of the two, not the
  looser.

- **An exec path containing a space ran the wrong binary.** systemd word-splits
  `ExecStart`, so `/opt/my apps/ghostrail` ran `/opt/my` with the rest as
  arguments. The exec path is now quoted in both unit kinds.

  The rule it was following, "paths are written as-is, with no quoting", is true
  of `WorkingDirectory`, which systemd stores verbatim. Generalizing it from one
  directive to the one line systemd parses as a command was the mistake.

- **A dashboard token containing a space was silently truncated**, and one
  containing a quote or backslash could change what the unit file meant. The
  `Environment=` value is quoted, and `start` now refuses a token containing a
  quote, backslash, or newline instead of half-escaping it.

- **Passing a different flag looked identical to a hand edit.** `start` decided
  a unit was hand-edited by comparing it to what it would write now, so
  `start --interval 10m` after a default `start` was refused as someone else's
  work. Generated units now carry a provenance marker, and the check asks
  whether the file still matches its own stamp.

  Units written before this have no marker and are reported as hand-edited,
  which is the safe direction: delete them and re-run `start` to regenerate them
  stamped.

## [0.11.0] - 2026-08-21

`install` offers to keep your ghostrails running.

### Added

- **`ghostrail install` offers to keep your ghostrails running.** It already
  asks about the two things it cannot infer, the factory image and the
  credentials file; keeping a factory running is the obvious next item, and
  until now nobody learned it was possible without going looking.

  It follows the conventions already there: `--start` / `--no-start` decide it
  outright with the negative winning whatever the order, otherwise it asks, and
  only on a TTY so a Dockerfile or CI install never blocks on stdin. It
  **defaults to no**, because every other offer's default reflects how safe it
  is to say yes and this one starts background processes that poll a tracker and
  spend money.

  Accepting runs `start` non-interactively over whatever is already marked
  `watch`. The registry records which ghostrails should run, and an installer is
  the wrong place to relitigate that.

  **The offer is skipped entirely when nothing is registered**, which is the
  common case for a first install. That makes this mostly useful on a reinstall
  or an upgrade, and the honest first-run sequence is still `install`, then
  `init`, then `start`.

## [0.10.0] - 2026-08-21

One place to see every ghostrail, started and stopped with them.

### Added

- **A cross-ghostrail dashboard, started and stopped with the ghostrails.**
  `ghostrail start` now brings up a dashboard alongside them, `stop` takes it
  down, and `status` lists it, so "what is this account running" has one answer
  rather than two. `--no-dashboard` skips it for a headless machine.

  It gets the same shape that already works: `watch` is the foreground per-repo
  process a ghostrail's unit invokes, and `ghostrail dashboard` is the
  foreground cross-ghostrail server the one shared dashboard unit invokes. Most
  people will never type it.

  The page shows every registered ghostrail with its `watch` flag as a checkbox,
  live service state, health, and recent runs from that ghostrail's own
  `.factory`. The checkbox is *desired* state and the page says so: a ticked box
  beside an inactive unit reads as "will start", not "running".

  `ghostrail board` and `ghostrail watch` are untouched, still single-repo and
  still run from the repo directory.

  The write route sets the `watch` flag and nothing else. It never starts or
  stops anything, so the worst a compromised dashboard can do is change which
  ghostrails come up next time rather than spend money, and it refuses a path
  that is not already registered rather than letting HTTP register arbitrary
  filesystem paths.

  **A CSRF guard ships with it.** The token story is inherited from `board`
  unchanged, which means no token on a loopback bind, so without this any
  website the operator visited could POST a form to the port and flip their
  watch flags. A request is refused when `Sec-Fetch-Site` says it is not
  same-origin, or when the content type is one of the three a form can send
  without a preflight. Every value of a repeated header counts, not the first,
  so leading with an innocent spelling cannot walk past it. TJ-1554 holds the
  wider auth question.

## [0.9.0] - 2026-08-21

ghostrail knows which repos it is set up for, and can keep them running.

### Added

- **`ghostrail start`, `stop`, and `status`.** A ghostrail can now be kept
  running as a user service instead of `ghostrail watch &`, which dies with the
  shell. `start` offers each registered ghostrail, pre-answered from its `watch`
  flag, records the answers, and makes the services match. `stop` takes them
  down without touching `watch`, because "not running right now" and "should not
  be running" are different statements. `status` prints what each one should be
  doing beside what it is doing.

  Units are per-ghostrail and keyed on a hash of the repo path, not the name.
  Names are display-only and duplicate freely: two repos scaffolded from the
  same template are both `code-local`, so keying on the name would give them one
  unit between them and starting the second would silently hijack the first.

  `TimeoutStopSec` is derived from each ghostrail's own `[guardrails].timeout`
  plus headroom. `watchLoop` checks its abort signal *before* each tick, so a
  SIGTERM mid-tick does not interrupt the running agent: the tick finishes
  first. A service manager that gives up sooner SIGKILLs a live agent run,
  orphaning its container and leaving the tracker issue claimed by a bot that no
  longer exists.

  An edited unit file is never overwritten, systemd is detected rather than
  assumed, and a platform with no supported manager gets the `watch` command to
  run by hand rather than a stack trace. launchd is detected but not yet
  supported, so a mac user gets an accurate message instead of a wrong one.

- **A central registry of ghostrails.** A repo ghostrail watches is *a
  ghostrail*; `~/.config/ghostrail/ghostrails.toml` records which ones this
  account knows about. `ghostrail init` registers the repo it scaffolds, and
  `ghostrail init --update` adopts one that predates the registry, which is how
  an existing factory joins without re-scaffolding. `ghostrail ls` prints them
  with each one's `watch` flag and whether its path still resolves.

  Until now the only answer to "which repos is ghostrail set up for" was
  "whichever directories you happen to run it in": everything lived in the repo,
  and `init` wrote nothing outside it. This is the foundation `ghostrail start`
  needs to have something to offer.

  `watch` is *desired* state, not live state. One flag, so the CLI, the
  dashboard, and the service units cannot disagree about what should be running.

  Registration never fails a command: an unwritable config dir warns and the
  scaffold still succeeds. Neither path ever changes `watch` on an entry that
  already exists, so re-running `--update` cannot switch a ghostrail back on
  after you deliberately turned it off.

### Fixed

- **The test suite could write into your real `~/.config/ghostrail/`.** Teaching
  `init` to register a ghostrail exposed it immediately: one run left twenty
  `/tmp` paths in a live registry. Commands default `env` to `process.env`, and
  `resolveGlobalDir` honours `GHOSTRAIL_HOME`, so any test calling a command
  without an isolated env reached the developer's own config. `test/setup.ts`
  now points the global dir at a throwaway directory for the whole suite, so a
  test written later cannot reintroduce it by forgetting.

## [0.8.0] - 2026-08-20

A template improvement can finally reach a repo that customized its prompts, and
the pull requests the factory opens are readable.

### Added

- **`ghostrail init <template> --update` carries a template change into a repo
  that customized its prompts.** `init` copies the templates once, and
  `customize` then tells the repo to edit them, so every later improvement was
  stranded: `--diff` reported drift and stopped, and `--force` overwrites the
  customization. Three improvements shipped in two days and none reached
  `timothyjordan/testbotpro`; each was ported by hand.

  Two jobs, split by whether the answer is mechanical. A file still hashing to
  its recorded baseline was never edited, so a changed template can overwrite it.
  A customized file is never written; instead `--update` names the **signals**
  the template gained that the repo's copy lacks, which is what every hand port
  actually consisted of:

  ```
    ghostrail/prompts/resolve-issue.md
      customized, and the template gained:
        placeholder   {{description}}
        result field  "testPlan"
  ```

  A real three-way merge is not possible: the manifest records a sha256 per
  file, not the text, so there is no base content to merge against, and many
  repos have no manifest at all. Naming the signals is what can be done without
  one, and it turns "diff 200 lines and infer intent" into a two-line list.

### Fixed

- **The drift report could not see a prompt the repo had relocated.** It walked
  the *template's* file list, so a repo pointing `[agent].prompt` at
  `ghostrail/prompts/` had every real prompt reported as `missing` alongside
  three files that do not exist. Template files are now paired with the repo's
  copies by **role**, read from both configs. An unreadable config falls back to
  the template's layout rather than silently skipping every prompt, which is a
  different case from a repo that simply has no `[triage]` section.

- **The PR body was an unreadable wall of text with no test plan.** `prBody`
  dropped the agent's summary in verbatim and added nothing but a footer, and
  agents write that summary as one unbroken paragraph. A real example,
  `testbotpro#53`: 1,400 characters covering what had shipped, the remaining
  gap, the implementation, the files wired, the tests added, the docs touched,
  and a version bump, all in a single block. Every fact true, none findable.
  Nothing said how to check the change by hand.

  The body is now composed markdown: a `## What changed` section, a
  `## How to test` section when there is one, then a `---` rule separating
  ghostrail's own footer from the agent's prose. The summary is trimmed and
  otherwise passed through byte for byte, because guessing at paragraph breaks
  would corrupt code fences; structure comes from the headings around it. The
  exact layout is pinned by a golden test, since the rendered body is the point.

  The `done` result gains an optional `testPlan`, and the templates now ask for
  a lead sentence plus bullets rather than one paragraph, with a test plan of
  concrete commands rather than a repeat of the gate. A missing `testPlan` omits
  the section rather than heading an empty one, so a repo whose scaffolded
  prompt predates the field gets the structural half immediately and the rest
  when its prompt catches up (see TJ-1534).

  `Publisher.openPullRequest` took `commitType` as a bare fourth positional.
  Two adjacent optional strings is the shape a caller transposes, so they became
  one named `PullRequestContent`.

## [0.7.5] - 2026-08-19

A noop no longer loses the work, and the agent gets told what the issue says.

Found by running the factory against `timothyjordan/testbotpro`. TJ-683 ran,
correctly reported no change because its work had already shipped, and then
disappeared: nothing on the tracker, nothing in the queue, one line in the
terminal.

### Fixed

- **A noop stranded the tracker item with no explanation.** `route()` handled
  `noop` by logging one line and returning. It called neither `source.comment`
  nor any reassignment, so the item kept the claim the tick had put on it: In
  Progress, assigned to the bot. Eligibility is `state=Todo,
  assignee=unassigned`, so the item was out of the queue permanently, and the
  only record that it had ever run was a line of terminal output.

  A noop now comments with the reason and hands the item to a human, the same
  shape as `blocked`. Deliberately **not** a reset, which is what
  `docs/index.md` and the `runTick` doc comment both claimed: returning the item
  to the eligible pool would have the next tick claim it, run the agent, and
  noop again, indefinitely, at full agent cost per tick. Both doc statements now
  match the code, as does `test/specs/runTick.md`, which was separately stale on
  `blocked` never resetting.

- **The noop reason never fired for an agent that followed the prompt.** The
  entry below gave the noop outcome a reason but only filled it on the path
  where the agent writes no result document, which is the rare path. The
  scaffolded prompts document a noop as `{"status":"noop"}` and never mention a
  reason, so a well-behaved agent writes one without any, and the comment still
  read "The agent gave no reason". Caught by a real `ghostrail run` against
  `timothyjordan/testbotpro`, not by the tests.

  A noop that arrives without a usable reason now takes one from the envelope's
  `result` field, whether or not a result document was written. That keeps the
  feature working on prompts written before `reason` existed, which matters
  because `init` copies the templates once and a repo keeps its copy. The
  templates now document `reason` as well, so a well-behaved agent supplies a
  better one than the recovery can reconstruct, and `respond` puts it in its PR
  comment the way the loop puts it in its tracker comment.

- **A silent agent and a deliberate noop were indistinguishable.** The adapter
  returned `{status:"noop"}` both when the agent wrote that document itself and
  when it exited 0 having written nothing at all, and the whole
  `claude -p --output-format json` envelope was discarded on the clean-exit
  path. Two very different events, one outcome, nothing to debug with.

  The noop outcome now carries a `reason`: from the agent's own result document
  when it wrote one, else recovered from the envelope's `result` field, which is
  where the agent's closing statement lives. The reason reaches the log, the run
  row, and the tracker comment. `describeSilentRun` orders its sources
  envelope-first, the mirror of `describeAgentFailure`, because on a clean exit
  stderr is incidental while the envelope holds the account.

- **The agent never saw the issue description.** The Linear queries selected
  `id identifier title url`, `WorkItem` had no description field, and
  `renderPrompt` substituted three placeholders. The agent's tool list is Read,
  Edit, Write, Bash, Grep, Glob, so the url in the prompt was dead weight it
  could never open. TJ-683's description says "Milestone issue, will be broken
  into sub-issues when started", exactly the fact that should have kept it out
  of the factory, and the agent spent 47 turns reconstructing scope from git
  history instead.

  The queries now fetch `description`, `WorkItem` carries it, and templates
  render `{{description}}`. A blank description is treated as absent and renders
  as `(no description on the tracker item)`, because a `### Description` heading
  followed by nothing reads as an issue that says nothing, which is a different
  and misleading claim.

- **`claude-setup` promised a curated profile and curated nothing.** Against a
  real `~/.claude` it reported `6 sections (6 keep, 0 drop)`. The signal list
  matched statuslines, keybindings, and IDE names, and had no signal for the
  class of rule that actually breaks a headless run.

  So the factory CLAUDE.md carried rules telling the agent to ask the user
  first, seek explicit permission, and gate `gh pr create` on an approval
  message that cannot exist in a `claude -p` run, alongside rules telling it to
  branch, commit, push, and open a PR, which contradict the scaffolded factory
  prompt's "Do not use git: the factory owns commits, branches, and PRs".

  Two signal families join the first: one for rules that wait on a human, one
  for git work the factory owns. Each drop is printed with the phrase that
  matched and why it disqualifies the section. Matching stays section-level and
  therefore coarse: a wrong drop costs a rule the operator can move into the
  repo's own CLAUDE.md, which the profile carries at run time, while a wrong
  keep costs a stalled run that is hard to diagnose.

## [0.7.4] - 2026-08-18

A container run can open its PR.

**Cut but never published.** No `v0.7.4` tag was pushed, so npm went from 0.7.3
straight to 0.7.5 and these fixes ship inside it. The entry stays as written,
because the work is real and the version gap should have an explanation rather
than a hole.

Five failures stood between a green run and a PR, each one hidden behind the
last. They are listed in the order a run hits them.

### Fixed

- **A run failed at the publish step in any repo whose `.gitignore` lists
  `.ghostrail/`.** After a full agent run and a green gate, publishing died with
  `git add -A -- . :(exclude).ghostrail failed: The following paths are ignored
  by one of your .gitignore files`.

  The publisher staged with one command and excluded the scratch dir with a
  pathspec. Git reads `:(exclude)<path>` as an explicit pathspec naming that
  path, so when the path is ignored it prints the ignored-paths warning and
  **exits 1**, even though the caller asked for it to be left out rather than
  added. The staging was already correct; only the exit code was wrong, and a
  nonzero git exit fails the run.

  Staging is now two commands: `git add -A -- .`, then
  `git reset -q -- .ghostrail`. That keeps the scratch dir out of every factory
  PR whether or not the repo ignores it, and `reset` (rather than
  `rm --cached`) leaves a scratch path that really is tracked alone instead of
  staging its deletion. The respond pass now also fails loudly when staging
  fails, rather than letting the commit proceed.

  Ignoring the scratch dir is what ghostrail's own scaffolding recommends, so
  this hit the well-configured repos hardest. It went unnoticed because
  ghostrail's own repo does not ignore `.ghostrail/`, and because earlier
  publish-step failures were hitting first.

- **A container run could not commit: "Author identity unknown".** A fresh
  container has no `user.name` or `user.email`, and git refuses to commit
  without them, so the next thing a green run hit was
  `fatal: unable to auto-detect email address (got 'root@<container>.(none)')`.

  `provision` now sets the factory's own identity, `ghostrail
  <ghostrail@users.noreply.github.com>`. The factory really is the author of the
  commit; the human's attribution comes from merging the PR. As with
  `safe.directory`, it is written with `--system` (the agent runs with `HOME`
  redirected at the staged Claude profile, so a `--global` write would land in a
  file nothing reads) and applied at provision time, so **an image built before
  this release works as soon as you upgrade the CLI.** The Dockerfile sets the
  same identity so a freshly built image is correct on its own.

- **A container run could not push: `origin` pointed at a host path.**
  `provision` clones from the configured repo path and copies the clone into the
  container, so when that path is a local directory (the normal case: the
  factory runs inside the repo) the clone's `origin` was the host path, and the
  push died with `fatal: '/path/to/repo' does not appear to be a git
  repository`.

  The workspace's `origin` is now set to the source repository's own origin URL
  before the clone is copied in, which is exactly what the token-free clone was
  already designed for: the push authenticates through the image's `gh`
  credential helper from the forwarded token. A `repoPath` that is already a URL
  is unchanged, and a source repo with no `origin` is left alone rather than
  given a URL ghostrail invented.

- **A run lost its PR at the last step when the repo had no `ghostrail`
  label.** With everything else fixed, the final command failed with
  `could not add label: 'ghostrail' not found`. A GitHub label is a per-repo
  object, it is not created on first use, and `gh pr create --label` refuses a
  name the repo has never seen. So a run that had already paid for the agent,
  gone green on the gate, and pushed the branch ended with nothing to show for
  it, over a label nothing had told the operator to create.

  `openPr` now creates each label before opening the PR. Never with `--force`,
  so a label the repo already uses keeps its own color and description, and the
  create's exit code is ignored on purpose: from the second run on it fails with
  "already exists", and `gh pr create` remains the authority on whether the PR
  can be opened. Dropping the label instead would have been worse than it looks,
  since `ghostrail respond` finds factory PRs by listing on it.

- **A run that failed after pushing blocked every later attempt at that item.**
  A factory branch name is derived from the item id, so every attempt uses the
  same name. A run that died after the push left that branch on the remote, and
  the next attempt branched from the base and pushed a divergent commit, which
  git rejected as non-fast-forward. One post-push failure therefore wedged the
  item: every later run redid the agent and the gate, then died at the push,
  until a human deleted the branch by hand.

  A rejected push now asks whether an open PR exists for that branch. With none,
  the branch is an unreviewed factory branch holding a commit nobody has been
  shown, so the push is retried with `--force` and the run finishes. With an open
  PR a human is involved: the run fails, names the PR, and points at the respond
  pass, which is what carries work forward on a PR that already exists. A push
  that failed for any other reason still surfaces as itself, with git's own
  message.

### Unchanged

- `local-worktree` needs none of the container fixes. It runs as the host user, in a
  worktree of the real repository, so the identity and the remote are already
  right there.

## [0.7.3] - 2026-08-17

The container backend can commit again.

### Fixed

- **A container-backend run could not commit anything.** Every run failed at the
  publish step with `fatal: detected dubious ownership in repository at '/work'`.
  The factory image runs as root, `docker cp` preserves host ownership, so the
  copied-in repo belonged to the host user's uid and git refused to touch it.
  That made the container backend unusable for any host uid other than 0, which
  is essentially everyone.

  `provision` now marks the workspace safe for git before returning, so no git
  command can run first. It uses `--system` rather than the `--global` that git's
  own hint suggests, because the agent runs with `HOME` redirected at the staged
  Claude profile and a `--global` write would land in a file nothing reads. The
  exact workdir is marked, never `safe.directory '*'`, which would disable the
  protection for every repository in the container.

  The Dockerfile sets the same config so a freshly built image is correct on its
  own, but the fix lives in the backend on purpose: **an image built before this
  release works as soon as you upgrade the CLI, with no rebuild.**

## [0.7.2] - 2026-08-17

Failed runs say why.

### Fixed

- **An agent failure reported no reason at all.** A failed run showed
  `claude exited 1: ` with nothing after the colon. The error was built from the
  agent's stderr alone, but ghostrail invokes `claude -p --output-format json`,
  which writes its result envelope to **stdout**. On the most common failures
  stderr is empty, so the reason existed on every one of them and was thrown
  away.

  The reason is now taken from stderr, else the envelope's `result` field, else
  raw stdout, else an explicit "the agent produced no output". No path ends in a
  dangling colon. The envelope is read both as a single object and as the last
  line of JSONL, since `stream-json` puts the final envelope last.

  A not-logged-in reason additionally names env-var auth and the `HOME`
  redirect, which is the specific trap: a composed Claude profile carries no
  `.credentials.json`, so an interactive `claude` login is invisible to the
  agent, while `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are unaffected
  by the redirect. Reasons are capped at 500 characters, since they land in a
  tracker comment and a run row.

## [0.7.1] - 2026-08-17

### Fixed

- **`self-update` no longer reports failure when you are already on the latest
  version.** It never asked the registry what `latest` was, so it read "the
  version did not change" as proof the install had landed under a different node
  version, printed a diagnostic inviting you to compare two paths that were in
  fact identical, and exited 1. Being current now says so and exits 0.

  It resolves `latest` before installing. That ordering is what makes the
  remaining diagnosis sound: with "nothing newer existed" ruled out first, an
  unchanged version really does mean the update went somewhere PATH does not
  resolve. When the registry cannot be reached, it says the latest version could
  not be determined rather than asserting a newer one exists.

## [0.7.0] - 2026-08-17

Reach the board from another machine, safely.

### Added

- **`ghostrail board --no-token`** serves the board off loopback with no
  authentication, for a trusted private network. A non-loopback bind still
  refuses to start without either a token or this flag, since the board exposes
  run history, issue titles, branch names, and gate output; the flag is the
  explicit way to say you accept that on this network. It warns when it applies,
  and a `--token` wins if you somehow pass both.

  Previously there was no override at all, so viewing the board from another
  machine meant inventing a token you did not want. The refusal message now
  names the flag, and `docs/index.md` gained a section on remote access,
  including SSH port-forwarding as the option that needs neither a token nor any
  exposure.

### Fixed

- **An empty board token was treated as a token, which bypassed the guard and
  authenticated nobody.** `token: ""` satisfied the non-loopback check, so the
  board would bind a routable address; the request check then compared the
  presented token against `""`, which is exactly what an unauthenticated request
  presents, so every request matched. The result was a board serving run
  history, issue titles, branch names, and gate output to anyone who could reach
  the host, while appearing to be authenticated.

  Reachable without doing anything unusual: an empty `GHOSTRAIL_BOARD_TOKEN` in
  a shell profile or a secrets file became `token: ""`, since only `undefined`
  was checked. An empty or whitespace-only token is now treated as no token for
  both the guard and request checking, so such a bind is refused unless
  `--no-token` says otherwise. A real token with surrounding whitespace is
  unaffected.

  Anyone who exposed the board with an empty token should assume it was readable
  by anything that could reach the host.

## [0.6.2] - 2026-08-15

self-update tells you the truth.

### Fixed

- **`ghostrail self-update` could report success without updating anything.** It
  trusted npm's exit code, and npm exiting 0 only means it installed something
  somewhere. When several node versions are installed (mise, nvm, asdf), the
  global prefix npm writes to is often not the one your PATH resolves, so the
  update lands under a different node and the version on PATH never changes.
  npm's own output was discarded, so there was no clue either.

  It now asks the binary your PATH actually finds. If the version did not
  change, that is a failure: it says so, shows what npm printed, and reports
  `npm root -g` alongside the resolved `ghostrail` path, since a disagreement
  between those two is the whole answer. A real update now reports the
  transition, `updated 0.6.1 -> 0.6.2`, rather than implying one.

- **A failed update no longer rewrites your skill and calls it current.** The
  skill step ran unconditionally by spawning `ghostrail skill`, which after a
  failed update is the *old* binary: it reinstalled the old skill and reported
  "already up to date". It now runs only when the CLI actually changed.

## [0.6.1] - 2026-08-15

The board starts on a port that is actually free.

### Fixed

- **`ghostrail board` no longer collides with Erlang tooling.** The default port
  was 4369, which is the IANA-registered port for EPMD, the Erlang Port Mapper
  Daemon, so any machine running RabbitMQ, CouchDB, or Elixir already held it
  and the board failed with `EADDRINUSE` through no fault of the user. The
  default is now 5050.

- **A busy port no longer stops the board.** When the port came from the default
  rather than from you, it tries the next few and reports the one it bound. A
  port you name with `--port` is never moved silently, because something (a
  bookmark, a proxy, a firewall rule) usually depends on that exact number; that
  case still fails, now with a message that says the port is in use rather than
  a bare `EADDRINUSE`.

### Changed

- **Help is now per-command.** `ghostrail` and `ghostrail help` show the command
  list and stop there, rather than every option of every command. `ghostrail
  help <command>` explains one command and lists its options, and `ghostrail
  <command> --help` does the same. That last form also fixes a real trap: typing
  `ghostrail watch --help` used to start a tick.

- **`ghostrail board`'s options are documented.** `--port`, `--bind`, and
  `--token` all existed but appeared nowhere in the help, which is what made the
  port collision look unfixable.

## [0.6.0] - 2026-08-15

Set up a new machine in one command.

### Added

- **`ghostrail image build`** builds the factory toolchain image from the
  Dockerfile that ships inside the npm package, so setting up the container
  backend no longer needs a repo checkout. `--tag` builds under your own tag;
  the default stays `ghostrail-factory:local`. Docker's output streams through,
  and its exit code is the command's.

- **`ghostrail install` now offers the two setup steps it used to leave to you**:
  building that image, and creating your credentials file. It asks only when
  stdin is a TTY, and `--image`/`--secrets` (or their `--no-` forms) decide it
  without asking. A non-interactive install with no flags skips both, so an
  install inside a Dockerfile or CI job can never block on a prompt. The image
  offer defaults to no, since most factories run on `local-worktree` and need no
  image; the secrets offer defaults to yes.

- **`scripts/` now ships in the package**, so `build-factory-image.sh` is
  available from an install rather than only a checkout.

### Changed

- The cutover guides no longer tell you to `git clone` the repo to reach the
  Dockerfile. It has shipped in the package all along.

## [0.5.0] - 2026-08-15

Set up your credentials without exporting them into a shell.

### Added

- **`ghostrail secrets-setup`** scaffolds the account-level credentials file at
  `~/.config/ghostrail/secrets.env`, so credentials no longer have to be
  `export`ed into a shell to be used. It reports what it would add, `--write`
  creates the file (mode `600`, in a `700` directory) or tops up an existing one
  with a commented placeholder for every credential the file does not mention
  yet, and then opens it in `$VISUAL` or `$EDITOR`. `--no-edit` skips the editor,
  as does a non-TTY invocation, so a headless run can never hang on one.

  It is append-only and idempotent: existing values are never rewritten, a
  commented placeholder counts as already present, keys ghostrail does not read
  are left alone, and a second run adds nothing. Output names keys only, never
  values. The placeholder list is derived from the same constant the container
  backend forwards, so the two cannot drift.

### Fixed

- **A secrets file line reading `export<TAB>KEY=value` set the wrong variable.**
  The parser stripped a leading `export` only when a single space followed it, so
  any other whitespace left the key as the literal `export\tKEY` and the real
  credential went unset. It now strips `export` followed by any whitespace, the
  way a shell does. Found by a property test while building `secrets-setup`.

## [0.4.0] - 2026-08-15

Take template improvements without losing your customizations.

### Added

- **`ghostrail init --diff`** reports how your scaffolded files stand against the
  template shipped with your CLI: up to date, locally customized, safe to take,
  a conflict, or missing. It prints the exact `diff` command for anything worth
  reviewing and never writes to the repo.
- **`init` now records what it scaffolded** in `ghostrail.template.json` (commit
  it). That baseline is what lets `--diff` tell a file *you* edited apart from
  one the *template* changed, which a plain diff cannot do.

  Repos scaffolded before this can adopt it: re-run `ghostrail init` once and
  every file still matching the template exactly gets a correct baseline, leaving
  only genuinely edited files unknown. An adopted baseline never overwrites one
  already recorded.

### Changed

- **The cutover guide no longer asks you to create a Linear bot user.** A label
  is a complete enqueue signal on its own, because the eligibility filter is
  cumulative and every field is optional. A dedicated bot user is a billable
  seat on any paid Linear plan and buys nothing the label does not.

  Dropping the `assignee` clause exposed behavior it had been masking: on
  failure, `reset()` returns an issue to its eligible state and unassigns it, so
  under a label-only filter it matches again on the next tick. The assignee
  clause had been acting as an unintended retry guard. Fine for manual ticks,
  a retry loop under `watch`; documented, and tracked as a real fix.

### Notes

- Previously there was no way to take a template improvement after `init`.
  Re-running skipped existing files and `--force` overwrote them wholesale,
  destroying gate commands, eligibility filters, and anything
  `/ghostrail customize` had written. Applying updates is still yours to do by
  hand; `--diff` tells you what and where.
- The `/ghostrail` skill is at 0.2.0 and now knows about `--diff`. Run
  `ghostrail self-update` (or `ghostrail skill`) to pick it up.

## [0.3.0] - 2026-08-08

### Fixed

- **A container run now uses your composed Claude profile.** It previously
  pointed `HOME` at a host directory that does not exist inside the container, so
  pinned skills, `CLAUDE.md`, and the headless-safe `settings.json` were silently
  absent and the run fell back to whatever the bare image had. The profile is now
  copied into the container at provision — outside the repo directory, so it can
  never be committed — and the agent uses the path the backend reports rather
  than a host path. `local-worktree` is unchanged.
- **`ghostrail skill --project` wrote to the wrong directory** for Cursor, GitHub
  Copilot, Gemini CLI, and OpenCode. Those agents read the shared
  `.agents/skills` convention inside a project; the per-agent directory is only
  the global location. A project install therefore landed somewhere the agent
  never looks.

### Added

- **The skill installer now knows 60 coding agents**, up from 11 — Goose, Droid,
  Qwen Code, Kilo, Crush, Amp, Trae and many more. Entries are inert until
  detected, so this costs nothing if you do not have a given agent installed.

### Notes

- Agent directories are taken from
  [vercel-labs/skills](https://github.com/vercel-labs/skills), whose list is
  maintained by pull requests from the agent authors, and are pinned by tests.

## [0.2.0] - 2026-08-08

Drive the factory from inside your coding agent.

### Added

- **`ghostrail skill`** installs a `/ghostrail` agent skill into the coding
  agents you actually have configured (detected, not assumed). It is idempotent:
  it prints a checklist of what it would change, then installs or updates as
  needed, and a re-run with nothing to do is a no-op. `--project` commits the
  skill with a repo instead of your user config, `--agent a,b` targets specific
  agents, `--link` keeps one shared copy symlinked from each, `--check` reports
  whether your copy is stale, and `uninstall` removes it.
- **`ghostrail install`** puts the CLI on your PATH and installs the skill in one
  step. It pins to the running version, so `npx ghostrail@x.y.z install` gives
  you exactly x.y.z.
- **`ghostrail self-update`** upgrades the CLI, then installs that version's
  skill.
- The skill's headline command is **`/ghostrail customize`**: it reads the repo
  (stack, CI workflow, test conventions) and proposes the edits that turn the
  generic scaffold into a factory that fits your codebase. Also `doctor`,
  `status`, `init`, and passthroughs for `run` / `respond` / `triage`.

### Changed

- `ghostrail init` no longer writes into `.claude/`. It scaffolds the repo's own
  files and points you at `ghostrail skill`, so nothing lands outside the repo
  as a side effect.

### Notes

- Uninstall only removes skills that are actually ghostrail's, matched on the
  skill's frontmatter name. A different product's skill that happens to share the
  directory name is left alone.

## [0.1.0] - 2026-08-07

The first real release: Phase 0 complete. Ghostrail turns a repo into a software
factory with one config file and a prompt. It finds eligible work in your
tracker, isolates it, runs a sandboxed coding agent that only writes files, gates
the result against a mirror of your CI, and opens a pull request. It never merges.

### Added

- **The loop.** `ghostrail run` performs one tick: discover eligible work, claim
  it, provision an isolated workspace, run the agent, gate a successful change,
  and route the outcome to a PR (done), back to a human (blocked), or a reset
  (failed/noop). Everything runs under a single global lock.
- **`ghostrail watch`** runs ticks on an interval until interrupted, the built-in
  alternative to cron. A throwing tick is caught and logged, not fatal.
- **`ghostrail respond`** folds new human comments, from the pull request *and*
  from its tracker issue, back into the branch, using hidden markers plus a
  per-PR watermark so it only acts on new comments.
- **`ghostrail triage`** decomposes a large issue into ordered sub-issues. The
  agent writes a decomposition plan; ghostrail applies it through the source, so
  tracker writes stay in the trusted layer. Applying a plan is resumable.
- **`ghostrail board`** serves the run store as a local dashboard, bound to
  loopback by default (a token is required for any non-loopback bind).
- **`ghostrail init <template>`** scaffolds `ghostrail.toml` and the full prompt
  set (`resolve-issue.md`, `respond.md`, `triage.md`) from the `code-local` or
  `content-loop` template. Safe for a fresh *or* an existing repo: existing files
  are kept unless `--force`.
- **`ghostrail artifacts`** and **`ghostrail claude-setup`** for the global
  artifact store and the factory Claude profile.
- **Backends** behind a five-verb contract (provision, exec, stream, result,
  teardown), both passing one shared conformance suite: `local-worktree` (zero
  infrastructure) and `container` (a fresh, disposable container per item).
- **Fully-ephemeral runs.** `[factory].source` clones the repo fresh per run and
  tears it down, so a factory needs no persisted local checkout.
- **Linear source** with a cumulative eligibility filter: team (required),
  project, state, label, and assignee (`unassigned` | `me` | a user). Assigning
  work to a dedicated bot user is the recommended enqueue signal.
- **Gate engine** running your CI commands in order inside the workspace,
  failing fast with per-step results.
- **Run store** (append-only `events.ndjson` + folded run rows + artifacts) and
  the global account settings / shared artifact store.
- **Guardrails**: per-item budget and timeout, max items per run, claim TTL, and
  in-repo `concurrency`. Secrets load with precedence repo > global > env and are
  redacted from output.
- **Token-free git auth.** Private clones authenticate from `GH_TOKEN` via a
  per-run credential helper (no token in the config), and the factory image bakes
  a `gh` credential helper so the in-container push authenticates too.

### Notes

- `auto_merge` hard-defaults to `false`. A human owns every merge.
- Work branches use the neutral `[output].branch_prefix` (default `ghostrail`),
  and the agent can declare a conventional-commit type per issue.

## [0.0.0] - 2026-08-03

- Placeholder publish to reserve the `ghostrail` package name on npm.

[0.7.1]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.7.1
[0.7.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.7.0
[0.6.2]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.6.2
[0.6.1]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.6.1
[0.6.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.6.0
[0.5.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.5.0
[0.4.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.4.0
[0.3.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.3.0
[0.2.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.2.0
[0.1.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.1.0
[0.0.0]: https://github.com/timothyjordan/ghostrail/releases/tag/v0.0.0

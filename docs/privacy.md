# Telemetry and Privacy

Ghostrail collects a small set of anonymous usage metrics from the CLI and `ghostrail.dev` so maintainers know which commands, agent connectors, isolation backends, issue trackers, and platforms operators rely on, and where onboarding checks fail.

Usage telemetry is enabled by default on interactive, non-CI CLI runs with a one-time notice printed to `stderr`. You can opt out at any time.

## How to opt out

Ghostrail evaluates opt-out rules in strict order. The first disabling rule wins:

1. **Standard `DO_NOT_TRACK` environment variable:** Set `DO_NOT_TRACK=1` (or `true`).
2. **Ghostrail environment variable:** Set `GHOSTRAIL_TELEMETRY=0` (or `false`, `off`, `no`).
3. **CI environments:** Telemetry is disabled automatically when `CI=true` or `CI=1`, unless `GHOSTRAIL_TELEMETRY=1` is explicitly set.
4. **Global CLI preference:** Run `ghostrail telemetry disable` to persist `enabled: false` in `~/.config/ghostrail/telemetry.json` (honoring `GHOSTRAIL_HOME` and `XDG_CONFIG_HOME`).
5. **Per-repository config:** Add `[telemetry]` with `enabled = false` to `ghostrail.toml`:

```toml
[telemetry]
enabled = false
```

Check your current status and active reason at any time:

```bash
ghostrail telemetry status
ghostrail telemetry disable
ghostrail telemetry enable
```

When telemetry is disabled, Ghostrail makes zero outbound telemetry requests.

## What is never collected

Ghostrail never collects:

- Repository names, git remote URLs, or branch names
- File paths or working directories
- Prompts, source code, diffs, or commit messages
- Issue IDs, titles, descriptions, or comments
- Pull request numbers, titles, or URLs
- Error messages or stack traces
- Usernames, email addresses, hostnames, or environment variable values
- IP addresses or geolocation data

Every CLI event passes through a pure runtime allowlist sanitizer (`src/telemetry/schema.ts`) before serialization. Unknown keys are stripped, string fields are validated against static enums, durations are bucketed into coarse ranges, and `$ip: null` is attached to every payload.

## Collected CLI events

All CLI events include these base properties:

| Property | Values |
|---|---|
| `cli_version` | Semver string (for example `0.24.0`) |
| `os_platform` | `darwin`, `linux`, `win32`, or `other` |
| `os_arch` | `arm64`, `x64`, or `other` |
| `node_major` | Major Node.js version integer (for example `22`) |
| `is_tty` | Boolean indicating whether `stderr` is a TTY |
| `$ip` | Always `null` |

Allowlisted CLI events:

| Event | Properties |
|---|---|
| `cli_command_completed` | `command` (static command name), `exit_code_bucket` (`0`, `1`, `other`), `duration_ms_bucket` (`<1s`, `1-10s`, `10-60s`, `>60s`) |
| `factory_init_completed` | `agent_kind`, `backend_kind`, `source_kind`, `has_reporig`, `has_ci`, `has_pr_review`, `interactive` |
| `factory_doctor_completed` | `agent_kind`, `backend_kind`, `source_kind`, `quick`, `pass_count`, `warn_count`, `fail_count`, `failed_check_ids` (static check IDs only, never `detail` or `fix` text) |
| `factory_run_completed` | `agent_kind`, `backend_kind`, `source_kind`, `outcome` (`done`, `blocked`, `failed`, `noop`, `skipped`), `duration_ms_bucket` |
| `factory_respond_completed` | `agent_kind`, `trigger` (`human_comment`, `ci_failure`, `pr_review`, `merge_command`), `outcome` (`responded`, `blocked`, `failed`, `noop`, `green`, `escalated`) |
| `factory_triage_completed` | `agent_kind`, `outcome` (`split`, `noop`, `failed`) |

## Anonymous installation ID

When telemetry is enabled, Ghostrail generates a random UUID v4 with `crypto.randomUUID()` and stores it in `~/.config/ghostrail/telemetry.json`. The ID is never derived from your OS username, hostname, git identity, hardware address, or repository URL. Deleting `telemetry.json` resets the ID with no link to prior events.

## Transport and reliability

The CLI posts directly to PostHog (`https://us.i.posthog.com/capture/`) using Node 22 native `fetch` with a 1500ms timeout and no third-party telemetry SDK dependency. Network errors, DNS failures, timeouts, and non-2xx responses are discarded silently. Telemetry never alters a command's exit code or writes errors to `stdout` or `stderr`.

## Website telemetry (`ghostrail.dev`)

`ghostrail.dev` uses PostHog in cookieless, memory-only mode:

- `persistence: "memory"` (no cookies, no `localStorage`)
- `autocapture: false`
- `disable_session_recording: true`
- `respect_dnt: true` (honors browser Do Not Track and Global Privacy Control)
- `property_denylist: ["$ip"]`

Allowlisted website events:

| Event | Properties |
|---|---|
| `$pageview` | Pathname only (query string and hash stripped) |
| `docs_copy_command` | `section` (static documentation section slug) |
| `cta_clicked` | `target` (static CTA identifier) |

## PostHog configuration and retention

Ghostrail's PostHog project discards client IP addresses at ingest and has GeoIP enrichment disabled. Event data is retained for up to 12 months for aggregate product metrics and then purged.

## Difference from OpenTelemetry operator observability

Anonymous product usage telemetry described on this page is separate from Ghostrail's operator observability (OpenTelemetry traces and metrics, tracked under `TJ-1400`). Operator observability is opt-in and exports detailed per-run telemetry strictly to an operator's own observability backend, never to Ghostrail.

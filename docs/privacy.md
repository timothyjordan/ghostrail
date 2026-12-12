# Telemetry and Privacy

Ghostrail collects a small set of anonymous usage metrics from the CLI and `ghostrail.dev` so maintainers know which commands, agent connectors, isolation backends, issue trackers, and platforms operators rely on, and where onboarding checks fail.

All telemetry goes to a single Google Analytics 4 (GA4) property, with Google Signals and ad personalization disabled, IP anonymization enabled at ingest, and 14-month data retention.

Usage telemetry is enabled by default on interactive, non-CI CLI runs with a one-time notice printed to `stderr`. Builds without configured GA4 credentials (such as source clones without secrets) stay completely inert. You can opt out at any time.

## How to opt out

### CLI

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

### Website (`ghostrail.dev`)

Any of the following prevents Google Analytics from loading on `ghostrail.dev`:

- Enable your browser's *Do Not Track* header (`1` or `yes`).
- Enable *Global Privacy Control* (`navigator.globalPrivacyControl === true`).
- Click the opt-out toggle on [`https://ghostrail.dev/privacy`](https://ghostrail.dev/privacy), which stores `"1"` under `localStorage` key `ghostrail:ga-opt-out` on this site only.
- For a system-wide opt-out, install Google's [Google Analytics opt-out browser add-on](https://tools.google.com/dlpage/gaoptout).

## What is not collected

Ghostrail does not collect:

- Repository names, git remote URLs, or branch names
- File paths or working directories
- Prompts, source code, diffs, or commit messages
- Issue IDs, titles, descriptions, or comments
- Pull request numbers, titles, or URLs
- Error messages or stack traces
- Usernames, email addresses, hostnames, or environment variable values
- Raw IP addresses (anonymized at ingest by GA4)

Every CLI event passes through a pure runtime allowlist sanitizer (`src/telemetry/schema.ts`) before serialization. Unknown keys are stripped, string fields are validated against static enums, booleans are serialized as `"true"` / `"false"`, durations are bucketed into coarse ranges, and every parameter stays within GA4 length and count limits.

## Collected CLI events

All CLI events include these base parameters:

| Parameter | Values |
|---|---|
| `app_name` | Always `"cli"` |
| `cli_version` | Semver string (for example `0.25.0`) |
| `os_platform` | `darwin`, `linux`, `win32`, or `other` |
| `os_arch` | `arm64`, `x64`, or `other` |
| `node_major` | Major Node.js version integer (for example `22`) |
| `is_tty` | `"true"` or `"false"` indicating whether `stderr` is a TTY |
| `session_id` | Random 16-hex-character ID per CLI invocation |
| `engagement_time_msec` | Always `1` (required for GA4 Measurement Protocol reporting) |

Allowlisted CLI events:

| Event | Parameters |
|---|---|
| `cli_command_completed` | `command` (static command name), `exit_code_bucket` (`0`, `1`, `other`), `duration_ms_bucket` (`<1s`, `1-10s`, `10-60s`, `>60s`) |
| `factory_init_completed` | `agent_kind`, `backend_kind`, `source_kind`, `has_reporig`, `has_ci`, `has_pr_review`, `interactive` (`"true"` / `"false"`) |
| `factory_doctor_completed` | `agent_kind`, `backend_kind`, `source_kind`, `quick` (`"true"` / `"false"`), `pass_count`, `warn_count`, `fail_count`, `failed_check_ids` (sorted, comma-separated static check IDs capped at 100 chars, or `"none"`, never `detail` or `fix` text) |
| `factory_run_completed` | `agent_kind`, `backend_kind`, `source_kind`, `outcome` (`done`, `blocked`, `failed`, `noop`, `skipped`), `duration_ms_bucket` |
| `factory_respond_completed` | `agent_kind`, `trigger` (`human_comment`, `ci_failure`, `pr_review`, `merge_command`), `outcome` (`responded`, `blocked`, `failed`, `noop`, `green`, `escalated`) |
| `factory_triage_completed` | `agent_kind`, `outcome` (`split`, `noop`, `failed`) |

## Anonymous installation ID

When telemetry is enabled and configured, Ghostrail generates a random UUID v4 with `crypto.randomUUID()` and stores it in `~/.config/ghostrail/telemetry.json` as the GA4 `client_id`. The ID is never derived from your OS username, hostname, git identity, hardware address, or repository URL. Deleting `telemetry.json` resets the ID with no link to prior events.

## Transport and reliability

The CLI posts directly to Google Analytics 4 Measurement Protocol (`https://www.google-analytics.com/mp/collect`) using Node 22 native `fetch` with a 1500 ms timeout and zero third-party telemetry SDK dependencies. Network errors, DNS failures, timeouts, and non-2xx responses are discarded silently. Telemetry never alters a command's exit code or writes errors to `stdout` or `stderr`.

## Website telemetry (`ghostrail.dev`)

`ghostrail.dev` loads standard async `gtag.js` only when `GA4_MEASUREMENT_ID` is configured at build time and no opt-out signal (Do Not Track, Global Privacy Control, or the `/privacy` toggle) is set:

- **Standard GA4 web measurement:** Page views, referrers, approximate region (IP is anonymized at ingest), and a `_ga` cookie. Google Signals and ad personalization are disabled (`allow_google_signals: false`, `allow_ad_personalization_signals: false`).
- **Allowlisted custom events:** All carry `app_name: "website"`:

| Event | Parameters |
|---|---|
| `docs_section_view` | `path_category` (`home`, `docs`, `privacy`, `terms`, `other`), `app_name` |
| `docs_copy_command` | `section` (static allowlisted slug such as `hero-install` or `docs-setup`), `app_name` |
| `cta_clicked` | `target` (static allowlisted CTA identifier such as `hero-quickstart` or `header-github`), `app_name` |

## Provider, configuration, and retention

All events go to Google Analytics 4. Google's privacy policy is at [policies.google.com/privacy](https://policies.google.com/privacy), and Google's overview of GA data controls is at [support.google.com/analytics/answer/6004245](https://support.google.com/analytics/answer/6004245). Data resides on Google's global infrastructure. Google Signals and ad personalization are disabled, IP anonymization is enabled, and event data retention is configured for 14 months.

### Maintainer configuration

- **CLI publish secrets:** Set `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET` as GitHub Actions repository secrets (read by `.github/workflows/release.yml` via `scripts/inject-telemetry-config.mjs`) or locally in gitignored `.env.local`.
- **Website deploy env:** Set `GA4_MEASUREMENT_ID` (or `PUBLIC_GA4_MEASUREMENT_ID`) in Cloudflare Workers Builds environment variables.
- **Runtime overrides (testing/staging):** `GHOSTRAIL_GA4_MEASUREMENT_ID`, `GHOSTRAIL_GA4_API_SECRET`, `GHOSTRAIL_GA4_ENDPOINT`, and `GHOSTRAIL_GA4_DEBUG=1` (targets `/debug/mp/collect`).
- **GA4 event-scoped custom dimensions:** Register these event parameters in GA4 Admin (`Data display` > `Custom definitions`) so they appear in standard reports and Explorations: `app_name`, `cli_version`, `os_platform`, `os_arch`, `node_major`, `is_tty`, `command`, `exit_code_bucket`, `duration_ms_bucket`, `agent_kind`, `backend_kind`, `source_kind`, `has_reporig`, `has_ci`, `has_pr_review`, `interactive`, `quick`, `failed_check_ids`, `outcome`, `trigger`, `path_category`, `section`, `target`.

## Difference from OpenTelemetry operator observability

Anonymous product usage telemetry described on this page is separate from Ghostrail's operator observability (OpenTelemetry traces and metrics). Operator observability is opt-in and exports detailed per-run telemetry strictly to an operator's own observability backend, never to Ghostrail.

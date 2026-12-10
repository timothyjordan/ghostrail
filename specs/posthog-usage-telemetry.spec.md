# Spec: Anonymous Usage Telemetry via PostHog (CLI and `ghostrail.dev`)

Source of intent: TJ-2117. Written before the implementation.

## Problem

As Ghostrail launches as an open-source MVP, maintainers have no visibility into which CLI commands, coding agent connectors, backends, issue trackers, or OS/Node versions operators actually use, or where `init` and `doctor` fail during onboarding.

At the same time, developer tools earn trust by being strict and transparent about privacy. Usage telemetry must never collect PII, source code, prompts, file paths, repository names, issue content, or error messages, must never slow down or break CLI commands when offline, and must honor standard opt-out signals immediately.

This feature is strictly distinct from Phase 3 OpenTelemetry operator observability (TJ-1400). Phase 3 OpenTelemetry exports detailed per-run traces and metrics to an operator's own observability backend. This spec covers lightweight, anonymous product usage telemetry sent to Ghostrail's PostHog project from the CLI and `ghostrail.dev`.

## Goals

1. Collect a small, strictly allowlisted set of anonymous lifecycle events from the Ghostrail CLI and `ghostrail.dev`.
2. Enforce zero-PII, zero-code, and zero-repo-name guarantees both by TypeScript types and by a runtime allowlist sanitizer tested with property-based tests.
3. Support clear, immediate opt-out via `DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, global config (`ghostrail telemetry disable`), and per-repo `ghostrail.toml` (`[telemetry] enabled = false`).
4. Show a clear one-time first-run notice on `stderr` and ship a public privacy guide (`docs/privacy.md`, published at `https://ghostrail.dev/privacy`).
5. Keep zero new runtime npm dependencies in the CLI by posting directly to PostHog's HTTP `/capture/` endpoint with Node 22 native `fetch`.

## Public surface

### Config schema addition (`src/config/schema.ts`, `src/config/load.ts`)

```ts
export interface TelemetryProjectConfig {
  /** Set false to disable CLI usage telemetry for this repository. Defaults to true. */
  enabled: boolean;
}
```

Optional `[telemetry]` section in `ghostrail.toml`:

```toml
[telemetry]
enabled = false
```

### Telemetry module (`src/telemetry/`)

```ts
// src/telemetry/schema.ts
export const TELEMETRY_EVENT_NAMES = [
  "cli_command_completed",
  "factory_init_completed",
  "factory_doctor_completed",
  "factory_run_completed",
  "factory_respond_completed",
  "factory_triage_completed",
] as const;
export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

export type DurationBucket = "<1s" | "1-10s" | "10-60s" | ">60s";
export type ExitCodeBucket = "0" | "1" | "other";

export interface TelemetryBaseProperties {
  cli_version: string;
  os_platform: "darwin" | "linux" | "win32" | "other";
  os_arch: "arm64" | "x64" | "other";
  node_major: number;
  is_tty: boolean;
}

export type TelemetryEvent =
  | {
      event: "cli_command_completed";
      properties: {
        command: AllowedCommand;
        exit_code_bucket: ExitCodeBucket;
        duration_ms_bucket: DurationBucket;
      };
    }
  | {
      event: "factory_init_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        has_reporig: boolean;
        has_ci: boolean;
        has_pr_review: boolean;
        interactive: boolean;
      };
    }
  | {
      event: "factory_doctor_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        quick: boolean;
        pass_count: number;
        warn_count: number;
        fail_count: number;
        failed_check_ids: AllowedCheckId[];
      };
    }
  | {
      event: "factory_run_completed";
      properties: {
        agent_kind: AgentKind | "other";
        backend_kind: BackendKind | "other";
        source_kind: SourceKind | "other";
        outcome: "done" | "blocked" | "failed" | "noop" | "skipped";
        duration_ms_bucket: DurationBucket;
      };
    }
  | {
      event: "factory_respond_completed";
      properties: {
        agent_kind: AgentKind | "other";
        trigger: "human_comment" | "ci_failure" | "pr_review" | "merge_command";
        outcome: "responded" | "blocked" | "failed" | "noop" | "green" | "escalated";
      };
    }
  | {
      event: "factory_triage_completed";
      properties: {
        agent_kind: AgentKind | "other";
        outcome: "split" | "noop" | "failed";
      };
    };

export interface PostHogPayload {
  api_key: string;
  event: TelemetryEventName;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, string | number | boolean | string[]>;
}

/** Pure allowlist sanitizer. Strips unknown keys and rejects disallowed values. */
export function sanitizeEvent(
  event: TelemetryEvent,
  base: TelemetryBaseProperties,
  distinctId: string,
  apiKey: string,
  nowIso: string,
): PostHogPayload;

// src/telemetry/config.ts
export interface TelemetryState {
  /** Random UUID v4, never derived from user, host, or repo identity. */
  anonymousId: string;
  /** True after the one-time notice has been printed to stderr. */
  noticeShown: boolean;
  /** Explicit user preference set via `ghostrail telemetry enable|disable`. */
  enabled?: boolean;
}

export interface TelemetryDecision {
  enabled: boolean;
  reason:
    | "enabled"
    | "do_not_track"
    | "env_disabled"
    | "ci_default"
    | "global_config_disabled"
    | "project_config_disabled";
}

export function resolveTelemetryEnabled(
  env: Record<string, string | undefined>,
  globalState?: TelemetryState,
  projectConfig?: TelemetryProjectConfig,
): TelemetryDecision;

// src/telemetry/client.ts
export interface TelemetryClient {
  track(event: TelemetryEvent): void;
  flush(timeoutMs?: number): Promise<void>;
}
```

### CLI command (`src/cli.ts`, `src/cli/commands.ts`)

```text
ghostrail telemetry status
ghostrail telemetry enable
ghostrail telemetry disable
```

## Behavior

### Opt-out precedence

`resolveTelemetryEnabled` evaluates rules in strict order; the first disabling rule wins:

1. **`DO_NOT_TRACK` env var:** If `DO_NOT_TRACK` is `"1"` or `"true"` (case-insensitive, trimmed), telemetry is disabled (`reason: "do_not_track"`).
2. **`GHOSTRAIL_TELEMETRY` env var:** If `GHOSTRAIL_TELEMETRY` is `"0"`, `"false"`, `"off"`, or `"no"` (case-insensitive, trimmed), telemetry is disabled (`reason: "env_disabled"`).
3. **CI environment default:** If `CI` is `"1"` or `"true"` (case-insensitive) and `GHOSTRAIL_TELEMETRY` is NOT explicitly `"1"` / `"true"`, telemetry is disabled (`reason: "ci_default"`). This prevents test suites and CI pipelines from inflating usage counts or making unexpected outbound requests.
4. **Global persisted preference:** If `<globalConfigDir>/telemetry.json` has `enabled: false`, telemetry is disabled (`reason: "global_config_disabled"`).
5. **Project config:** If the loaded `ghostrail.toml` has `[telemetry] enabled = false`, telemetry is disabled (`reason: "project_config_disabled"`).
6. Otherwise, telemetry is enabled (`reason: "enabled"`).

When disabled, Ghostrail makes zero network calls to PostHog and does not create or read a remote session.

### Anonymous installation ID

- Stored in `<globalConfigDir>/telemetry.json` (honoring `GHOSTRAIL_HOME` and `XDG_CONFIG_HOME`, matching `src/global/store.ts`).
- Generated with `crypto.randomUUID()` (UUID v4). Never derived from OS username, hostname, git email, MAC address, or repository URL.
- Deleting `telemetry.json` resets the ID cleanly with no link to previous events.

### Strict zero-PII, zero-code, zero-repo-name guarantees

1. **Never collected:** repository names, git remote URLs, branch names, file paths, working directories, prompts, source code, diffs, issue IDs/titles/descriptions, PR titles/numbers/URLs, commit messages, error messages, stack traces, usernames, emails, hostnames, environment variable values, or IP addresses.
2. **Runtime allowlist sanitizer (`sanitizeEvent`):**
   - Only accepts the exact event names in `TELEMETRY_EVENT_NAMES`.
   - Copies only the declared allowlisted keys for that event plus `TelemetryBaseProperties` and `$ip: null` (instructing PostHog not to store client IP, alongside project-level IP anonymization).
   - Every string field is validated against its fixed enum (`AllowedCommand`, `AgentKind`, `BackendKind`, `SourceKind`, `AllowedCheckId`, `DurationBucket`, `ExitCodeBucket`, or semver `cli_version`). Any unexpected value is coerced to `"other"` or dropped, never sent raw.
   - `failed_check_ids` only allows static check IDs from `AllowedCheckId` (for example `"config"`, `"component:ci"`, `"component:pr-review"`, `"probe:linear-auth"`), never `detail` or `fix` text.
   - Duration is bucketed (`<1s`, `1-10s`, `10-60s`, `>60s`) rather than sent as exact milliseconds.
3. **PostHog project configuration:**
   - Default CLI ingest host: `https://us.i.posthog.com` (overridable via `GHOSTRAIL_POSTHOG_HOST` for testing or staging).
   - Default mode: enabled by default on interactive non-CI runs with a clear one-time first-run opt-out notice on `stderr`, and automatically disabled in CI or when `DO_NOT_TRACK=1` or `GHOSTRAIL_TELEMETRY=0`.
   - IP address discarding enabled in PostHog project settings.
   - GeoIP enrichment disabled.
   - Only the public PostHog project write key (ingest-only, safe to embed in open-source clients) is configured, overridable via `GHOSTRAIL_POSTHOG_KEY` for testing or staging.

### Transport, reliability, and performance

- Uses Node 22 native `fetch` to `POST https://us.i.posthog.com/capture/` (or `<GHOSTRAIL_POSTHOG_HOST>/capture/`) with `Content-Type: application/json`.
- Every request uses an `AbortSignal.timeout(1500)` cap (1.5 seconds max).
- `track(...)` queues the request in memory and never throws; `flush()` awaits pending requests up to `1500ms` before CLI exit and silently discards any network error, DNS failure, timeout, or non-2xx response.
- Telemetry must never change a command's exit code or print errors to `stdout` or `stderr`.

### First-run notice

- On the first interactive CLI run (`isTTY` on `stderr`) where telemetry is enabled and `telemetry.json` does not yet have `noticeShown: true`:
  - Print a short, plain notice to `stderr` (never `stdout`, so `--json` and piped output remain clean):
    ```text
    Ghostrail collects anonymous usage metrics (command names, adapter kinds, OS/Node version).
    No code, prompts, repo names, paths, or personal data are ever collected.
    Opt out anytime: `ghostrail telemetry disable` or set DO_NOT_TRACK=1.
    Details: https://ghostrail.dev/privacy
    ```
  - Persist `noticeShown: true` in `telemetry.json`.
- Do not print the notice when telemetry is disabled or when `stderr` is not a TTY.

### `ghostrail.dev` website telemetry

- Targets `https://us.i.posthog.com/capture/` directly (or an optional Cloudflare Pages/Workers reverse proxy at `https://ghostrail.dev/ingest`).
- Implemented as a zero-dependency, cookieless, memory-only browser client (no cookies, no `localStorage`, no `sessionStorage`, no fallback to browser storage, and no persistent cross-session identifiers):
  - Ephemeral random UUID v4 generated per page load and held only in memory.
  - No autocapture and no session recording.
  - Honors `navigator.doNotTrack` (`"1"` / `"yes"`) and `navigator.globalPrivacyControl === true` with zero outbound requests.
  - Sends `$ip: null` and `$process_person_profile: false` on every payload.
  - If `posthog-js` is ever used instead, it must configure `cookieless_mode: "always"` alongside `persistence: "memory"`, `person_profiles: "never"`, `autocapture: false`, `disable_session_recording: true`, `respect_dnt: true`, and `property_denylist: ["$ip"]`.
- Allowlisted web events only:
  - `$pageview` (pathname only, query string and hash stripped)
  - `docs_copy_command` (`{ section: string }`, static allowlisted section slug)
  - `cta_clicked` (`{ target: string }`, static allowlisted CTA identifier)

### Privacy documentation (`docs/privacy.md`)

Ship `docs/privacy.md` (and publish it at `https://ghostrail.dev/privacy`, linked from `README.md`) covering:
- The complete table of collected CLI and web events and properties.
- The explicit list of what is never collected.
- All opt-out mechanisms (`DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, `ghostrail telemetry disable`, `[telemetry] enabled = false`).
- Data retention window and PostHog cookieless / IP-discard configuration.
- Clear explanation of how product telemetry differs from Phase 3 OpenTelemetry operator observability (TJ-1400).

## Unaffected

- Local run store (`.factory/events.ndjson` / `<stateHome>/repos/<key>`) and dashboard/board APIs are unchanged.
- Phase 3 OpenTelemetry operator observability (TJ-1400) remains completely separate and opt-in for operators' own infrastructure.
- Existing CLI command exit codes, `stdout` output, and `--json` formatting are unchanged.
- `package.json` runtime dependencies remain unchanged (no `posthog-node` dependency required).

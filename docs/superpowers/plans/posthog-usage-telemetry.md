# Implementation Plan: Anonymous Usage Telemetry via PostHog (CLI and `ghostrail.dev`)

**Spec:** `specs/posthog-usage-telemetry.spec.md`
**Linear:** `TJ-2117`
**Goal:** Add strictly anonymous, zero-PII PostHog usage telemetry to the Ghostrail CLI and `ghostrail.dev` with zero new CLI runtime dependencies, standard opt-outs, a first-run notice, and public privacy documentation.

## Architecture overview

- `src/telemetry/schema.ts`: Strict event union, allowed enum sets, duration/exit bucketing helpers, and pure runtime allowlist sanitizer (`sanitizeEvent`).
- `src/telemetry/config.ts`: Opt-out resolution (`resolveTelemetryEnabled`), `telemetry.json` persistence in `<globalConfigDir>`, UUID v4 generation, and one-time first-run notice helper.
- `src/telemetry/client.ts`: Fire-and-forget PostHog HTTP `/capture/` client built on Node 22 native `fetch` with a 1500ms timeout and silent failure handling.
- `src/telemetry/index.ts`: Barrel exports and factory helper for CLI wiring.
- `src/config/schema.ts` & `src/config/load.ts`: Optional `[telemetry] enabled = false` per-repo override.
- `src/cli.ts` & `src/cli/commands.ts`: `ghostrail telemetry status|enable|disable` subcommand and non-blocking lifecycle event hooks.
- `docs/privacy.md`: Public privacy documentation (source for `https://ghostrail.dev/privacy`).

## Tasks

### Task 1: Implement telemetry event schema and runtime allowlist sanitizer

**Files:**
- Create: `src/telemetry/schema.ts`
- Test: `tests/telemetry/schema.test.ts`

**Steps:**
1. Define `TELEMETRY_EVENT_NAMES`, `AllowedCommand`, `AllowedCheckId`, `DurationBucket`, `ExitCodeBucket`, `TelemetryBaseProperties`, `TelemetryEvent`, and `PostHogPayload`.
2. Implement `bucketDurationMs(ms)` and `bucketExitCode(code)`.
3. Implement `sanitizeEvent(...)` to construct a `PostHogPayload` copying only allowlisted keys, coercing unknown enum values to `"other"`, filtering `failed_check_ids` to `AllowedCheckId`, and attaching `$ip: null`.
4. Write unit tests and `fast-check` property-based tests proving that arbitrary injected keys, file paths, repo URLs, emails, and free-form strings can never pass through `sanitizeEvent`.

### Task 2: Implement opt-out resolution, `telemetry.json` state, and first-run notice

**Files:**
- Create: `src/telemetry/config.ts`
- Modify: `src/config/schema.ts` (add optional `telemetry?: TelemetryProjectConfig`)
- Modify: `src/config/load.ts` (parse `[telemetry]` section)
- Test: `tests/telemetry/config.test.ts`

**Steps:**
1. Implement `resolveTelemetryEnabled(env, globalState, projectConfig)` enforcing the exact precedence order (`DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, `CI=true`, global `enabled: false`, project `enabled: false`).
2. Implement `readTelemetryState` / `writeTelemetryState` under `<globalConfigDir>/telemetry.json` using the existing global config dir resolver from `src/global/store.ts`.
3. Implement `maybeShowTelemetryNotice(state, decision, stderr, isTty)` so the notice prints once to `stderr` only on interactive enabled runs and never touches `stdout`.
4. Add unit tests covering every opt-out path, CI override behavior, UUID v4 generation, and first-run notice idempotency.

### Task 3: Implement zero-dependency PostHog HTTP client

**Files:**
- Create: `src/telemetry/client.ts`
- Create: `src/telemetry/index.ts`
- Test: `tests/telemetry/client.test.ts`

**Steps:**
1. Implement `PostHogTelemetryClient` using injectable `fetch` (defaulting to global `fetch`) posting to `https://us.i.posthog.com/capture/` (overridable via `GHOSTRAIL_POSTHOG_HOST`) with `AbortSignal.timeout(1500)`.
2. Implement `NoopTelemetryClient` returned whenever `resolveTelemetryEnabled` is false (auto-disabled in CI, `DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, or config opt-out; enabled by default otherwise with a one-time `stderr` notice).
3. Ensure `track()` and `flush()` never throw, never log errors, and resolve cleanly on timeout, offline failure, or non-2xx HTTP status.
4. Add unit tests with stubbed `fetch` verifying payload shape, timeout abort handling, offline resilience, and zero network calls when disabled.

### Task 4: Add `ghostrail telemetry` CLI subcommand and wire lifecycle hooks

**Files:**
- Modify: `src/cli.ts`
- Modify: `src/cli/commands.ts`
- Modify: `src/commands/help.ts`
- Test: `tests/cli/telemetry.test.ts`

**Steps:**
1. Add `cmdTelemetry` handling `status`, `enable`, and `disable` (`status` prints enabled/disabled and the active reason, such as `DO_NOT_TRACK=1` or global config).
2. Wire `cli_command_completed` at the top-level CLI dispatch in `src/cli.ts` (flushing before returning exit code).
3. Wire `factory_init_completed`, `factory_doctor_completed`, `factory_run_completed`, `factory_respond_completed`, and `factory_triage_completed` at the end of their respective command handlers, passing only allowlisted metadata.
4. Add unit tests confirming `ghostrail telemetry disable` persists `enabled: false`, `status` reports the active reason, `--json` stdout stays clean even on first run, and disabled telemetry makes zero calls.

### Task 5: Write privacy documentation and `ghostrail.dev` cookieless snippet

**Files:**
- Create: `docs/privacy.md`
- Modify: `README.md` (add concise Telemetry & Privacy section linking to `docs/privacy.md`)
- Note: Website repo (`ghostrail.dev`) receives the cookieless PostHog snippet (`persistence: "memory"`, `autocapture: false`, `disable_session_recording: true`, `respect_dnt: true`, using `https://us.i.posthog.com` or an optional Cloudflare Pages/Workers reverse proxy at `https://ghostrail.dev/ingest`) and serves `docs/privacy.md` at `/privacy` as a follow-up in the website repository (respecting the AGENTS.md boundary against modifying external repositories without explicit approval).

**Steps:**
1. Author `docs/privacy.md` in plain, direct English with the full event table, zero-PII guarantees, opt-out instructions, and distinction from Phase 3 OpenTelemetry (`TJ-1400`).
2. Add a concise Telemetry & Privacy section to `README.md`.

## Verification

Run all local checks before committing each task and before opening a PR:

```bash
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:e2e
pnpm build
```

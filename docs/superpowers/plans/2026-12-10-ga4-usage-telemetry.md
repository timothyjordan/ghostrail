# GA4 Usage Telemetry Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate Ghostrail's anonymous CLI and `ghostrail.dev` usage telemetry from PostHog to Google Analytics 4 (GA4 Measurement Protocol for CLI, direct async `gtag.js` for the website), matching `a14y` and `testbotpro`.

**Architecture:** Bake `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET` into a gitignored `src/generated/telemetry-config.ts` at build time so OSS clones stay inert while published builds report via Node 22 native `fetch` to GA4 Measurement Protocol. On `ghostrail.dev`, render an Astro `Analytics.astro` component that loads `gtag.js` asynchronously only when `GA4_MEASUREMENT_ID` is set at build time and DNT, GPC, and the `/privacy` toggle are all clear.

**Tech Stack:** TypeScript, Node 22 native `fetch`, Astro 5 static site (`website/`), Vitest, fast-check, Playwright, Biome, GitHub Actions.

**Spec:** `specs/ga4-usage-telemetry.spec.md`

## Global Constraints

- Zero new runtime npm dependencies in root `package.json` or `website/package.json`.
- Never commit real `GA4_MEASUREMENT_ID` or `GA4_MP_API_SECRET` values into git; `src/generated/telemetry-config.ts` must stay gitignored.
- Keep `src/telemetry/config.ts` opt-out precedence, `telemetry.json` format, and `ghostrail telemetry status|enable|disable` unchanged.
- All GA4 Measurement Protocol parameters must respect GA4 limits (event name `<= 40` chars matching `/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/`, param name `<= 40` chars, string value `<= 100` chars, `<= 25` params per event) and include `session_id` and `engagement_time_msec: 1`.
- Plain, direct English with no em dashes or spaced hyphens as sentence punctuation in docs, specs, comments, and copy.

## Review Focus

- `failed_check_ids` overflow: when all 19 doctor checks fail (concatenated length exceeds 100 chars), `formatFailedCheckIds` must drop trailing IDs cleanly instead of slicing a check ID in half.
- Empty env override: setting `GHOSTRAIL_GA4_MEASUREMENT_ID=""` or `GHOSTRAIL_GA4_API_SECRET=""` must disable sending even when baked generated constants are non-empty.
- Corrupt or malicious build-time `GA4_MEASUREMENT_ID` (for example `G-123"><script>alert(1)</script>`): `isValidGa4Id` must reject it so `Analytics.astro` renders nothing.
- Read-only or unavailable `localStorage` on `/privacy` (private browsing / restricted iframe): the opt-out check and toggle must never throw page errors.
- Stale `website/dist` in Playwright E2E: `e2e/website.spec.ts` must rebuild `website/dist` with a controlled env so tests verify both inert (unset ID) and active (synthetic `G-TEST123456`) website builds deterministically.

---

### Task 1: Add build-time GA4 config injector and wire npm scripts + release workflow

**Files:**
- Create: `scripts/inject-telemetry-config.mjs`
- Create: `test/telemetry/inject-config.test.ts`
- Modify: `.gitignore`
- Modify: `package.json:32-44`
- Modify: `.github/workflows/release.yml:55-105`

**Interfaces:**
- Produces:
  - `loadEnvLocal(filePath: string, env?: Record<string, string | undefined>): void` in `scripts/inject-telemetry-config.mjs`
  - `injectTelemetryConfig(rootDir?: string, env?: Record<string, string | undefined>): { target: string; measurementId: string | null; apiSecret: string | null }` in `scripts/inject-telemetry-config.mjs`
  - Generated module `src/generated/telemetry-config.ts` exporting `GA4_MEASUREMENT_ID: string | null` and `GA4_MP_API_SECRET: string | null`

- [ ] **Step 1: Write failing unit tests in `test/telemetry/inject-config.test.ts`**
  Cover:
  1. `loadEnvLocal` parses `KEY=VALUE`, `export KEY="VALUE"`, single-quoted values, comments, blank lines, and never overwrites keys already defined in `env`.
  2. `injectTelemetryConfig` writes `src/generated/telemetry-config.ts` with non-null JSON-encoded strings when `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET` come from `env` or `.env.local` (with real `env` winning over `.env.local`).
  3. `injectTelemetryConfig` writes `null` for both constants when neither `env` nor `.env.local` defines them.

- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/telemetry/inject-config.test.ts`
  Expected: FAIL because `scripts/inject-telemetry-config.mjs` does not exist.

- [ ] **Step 3: Implement `scripts/inject-telemetry-config.mjs` and wire config files**
  - Create `scripts/inject-telemetry-config.mjs` matching the `testbotpro` pattern (double-quoted generated TypeScript for Biome consistency, `realpathSync` guard for direct CLI execution).
  - Add `src/generated/` to `.gitignore`.
  - Add `"telemetry:inject": "node scripts/inject-telemetry-config.mjs"` in `package.json`, and chain `pnpm telemetry:inject && ...` into `build`, `typecheck`, `test`, and `test:unit`.
  - Pass `GA4_MEASUREMENT_ID: ${{ secrets.GA4_MEASUREMENT_ID }}` and `GA4_MP_API_SECRET: ${{ secrets.GA4_MP_API_SECRET }}` into the `Build` and `Publish to npm` steps in `.github/workflows/release.yml`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `pnpm telemetry:inject && pnpm vitest run test/telemetry/inject-config.test.ts`
  Expected: PASS and `src/generated/telemetry-config.ts` is created and untracked by git (`git status` stays clean for generated file).

- [ ] **Step 5: Commit**
  ```bash
  git add scripts/inject-telemetry-config.mjs test/telemetry/inject-config.test.ts .gitignore package.json .github/workflows/release.yml
  git commit -m "feat(telemetry): add build-time GA4 config injector and release wiring"
  ```

---

### Task 2: Migrate CLI event sanitizer (`src/telemetry/schema.ts`) to GA4 Measurement Protocol payload

**Files:**
- Modify: `src/telemetry/schema.ts`
- Modify: `test/telemetry/schema.test.ts`

**Interfaces:**
- Produces:
  - `export type Ga4ParamValue = string | number;`
  - `export interface Ga4Event { name: TelemetryEventName; params: Record<string, Ga4ParamValue>; }`
  - `export interface Ga4MpPayload { client_id: string; events: Ga4Event[]; }`
  - `export function formatFailedCheckIds(values: unknown): string;`
  - `export function sanitizeEvent(event: TelemetryEvent, base: TelemetryBaseProperties, clientId: string, sessionId: string): Ga4MpPayload;`

- [ ] **Step 1: Update unit and property tests in `test/telemetry/schema.test.ts` to assert GA4 payload shape**
  Cover:
  1. `sanitizeEvent` returns `{ client_id, events: [{ name, params }] }` with `app_name: "cli"`, `session_id`, `engagement_time_msec: 1`, `is_tty: "true" | "false"`, and no `$ip` or `api_key` fields.
  2. Boolean event fields (`has_reporig`, `has_ci`, `has_pr_review`, `interactive`, `quick`) serialize as `"true"` or `"false"`.
  3. `formatFailedCheckIds` returns `"none"` for empty/non-array/disallowed inputs, deduplicates and sorts valid IDs, and when all 19 `ALLOWED_CHECK_IDS` are supplied, returns a `<= 100`-char comma-separated string where every comma-split token is an exact member of `ALLOWED_CHECK_IDS` (no half-truncated IDs).
  4. `fast-check` property test proves arbitrary injected keys, file paths, repo URLs, emails, and free-form strings never leak into `Ga4MpPayload`, and every param key is `<= 40` chars, every string value is `<= 100` chars, and param count is `<= 25`.

- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/telemetry/schema.test.ts`
  Expected: FAIL because `sanitizeEvent` still returns `PostHogPayload`.

- [ ] **Step 3: Update `src/telemetry/schema.ts`**
  - Replace `PostHogPayload` with `Ga4ParamValue`, `Ga4Event`, and `Ga4MpPayload`.
  - Implement `formatFailedCheckIds(values: unknown): string` using `sanitizeCheckIds`, sorting alphabetically, and accumulating full IDs while total length stays `<= 100` (returning `"none"` if empty).
  - Update `sanitizeEvent(event, base, clientId, sessionId)` to produce `Ga4MpPayload` with `app_name: "cli"`, `session_id`, `engagement_time_msec: 1`, stringified booleans, and `failed_check_ids: formatFailedCheckIds(raw.failed_check_ids)`.

- [ ] **Step 4: Run test to verify it passes**
  Run: `pnpm vitest run test/telemetry/schema.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/telemetry/schema.ts test/telemetry/schema.test.ts
  git commit -m "feat(telemetry): emit GA4 Measurement Protocol payloads from sanitizer"
  ```

---

### Task 3: Replace PostHog HTTP client with GA4 Measurement Protocol client

**Files:**
- Modify: `src/telemetry/client.ts`
- Modify: `src/telemetry/index.ts`
- Modify: `test/telemetry/client.test.ts`
- Modify: `test/cli/telemetry.test.ts` (verify/adjust any PostHog env var names if referenced)

**Interfaces:**
- Consumes: `Ga4MpPayload`, `sanitizeEvent`, `TelemetryBaseProperties`, `TelemetryEvent` from `./schema.js`; `GA4_MEASUREMENT_ID`, `GA4_MP_API_SECRET` from `../generated/telemetry-config.js`
- Produces:
  - `DEFAULT_GA4_ENDPOINT = "https://www.google-analytics.com"`
  - `Ga4ClientOptions` and `Ga4TelemetryClient implements TelemetryClient` in `src/telemetry/client.ts`
  - `newSessionId(): string` (16-hex-char random ID) and `createTelemetrySession(...)` in `src/telemetry/index.ts`

- [ ] **Step 1: Update unit tests in `test/telemetry/client.test.ts`**
  Cover:
  1. `Ga4TelemetryClient` posts sanitized `Ga4MpPayload` to `https://www.google-analytics.com/mp/collect?measurement_id=<id>&api_secret=<secret>` (URL-encoded) with `Content-Type: application/json`.
  2. Setting `debug: true` targets `/debug/mp/collect`.
  3. Network errors, non-2xx responses, and slow requests exceeding `timeoutMs` are silently swallowed without throwing.
  4. `createTelemetrySession` returns `NoopTelemetryClient` with zero network calls when disabled, or when either `measurementId` or `apiSecret` is missing/empty (including explicit `GHOSTRAIL_GA4_MEASUREMENT_ID=""` or `GHOSTRAIL_GA4_API_SECRET=""`).
  5. `createTelemetrySession` respects `GHOSTRAIL_GA4_MEASUREMENT_ID`, `GHOSTRAIL_GA4_API_SECRET`, `GHOSTRAIL_GA4_ENDPOINT`, and `GHOSTRAIL_GA4_DEBUG=1`, and generates a 16-hex-char `session_id` per session.

- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run test/telemetry/client.test.ts test/cli/telemetry.test.ts`
  Expected: FAIL because `Ga4TelemetryClient` is not implemented yet.

- [ ] **Step 3: Implement `Ga4TelemetryClient` in `src/telemetry/client.ts` and wire `src/telemetry/index.ts`**
  - Replace `PostHogTelemetryClient`, `DEFAULT_POSTHOG_HOST`, and `DEFAULT_POSTHOG_KEY` with `Ga4TelemetryClient` and `DEFAULT_GA4_ENDPOINT`.
  - In `src/telemetry/index.ts`, read baked `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET` from `../generated/telemetry-config.js`, allow env overrides via `GHOSTRAIL_GA4_MEASUREMENT_ID`, `GHOSTRAIL_GA4_API_SECRET`, `GHOSTRAIL_GA4_ENDPOINT`, and `GHOSTRAIL_GA4_DEBUG`, generate a per-session 16-hex-char `sessionId` via `randomBytes(8).toString("hex")`, and return `NoopTelemetryClient` whenever either credential is empty.

- [ ] **Step 4: Run tests and typecheck to verify pass**
  Run: `pnpm vitest run test/telemetry/ test/cli/telemetry.test.ts && pnpm typecheck`
  Expected: PASS with zero errors.

- [ ] **Step 5: Commit**
  ```bash
  git add src/telemetry/client.ts src/telemetry/index.ts test/telemetry/client.test.ts test/cli/telemetry.test.ts
  git commit -m "feat(telemetry): replace PostHog client with GA4 Measurement Protocol client"
  ```

---

### Task 4: Add direct async GA4 instrumentation and opt-out toggle to `ghostrail.dev`

**Files:**
- Create: `website/src/lib/analytics-helpers.ts`
- Create: `test/telemetry/website-analytics.test.ts`
- Create: `website/src/components/Analytics.astro`
- Modify: `website/src/layouts/BaseLayout.astro`
- Modify: `website/src/layouts/DocsLayout.astro`
- Modify: `website/src/pages/index.astro`
- Modify: `website/src/components/Header.astro`
- Modify: `website/src/components/Footer.astro`
- Modify: `website/src/pages/privacy.astro`

**Interfaces:**
- Produces:
  - `isValidGa4Id(value: string | undefined): boolean` in `website/src/lib/analytics-helpers.ts`
  - `categorizePath(pathname: string): "home" | "docs" | "privacy" | "terms" | "other"` in `website/src/lib/analytics-helpers.ts`
  - `GA_OPT_OUT_STORAGE_KEY = "ghostrail:ga-opt-out"` in `website/src/lib/analytics-helpers.ts`
  - `Analytics.astro` component rendered inside `<head>` of `website/src/layouts/BaseLayout.astro`

- [ ] **Step 1: Write failing unit tests in `test/telemetry/website-analytics.test.ts`**
  Cover:
  1. `isValidGa4Id` accepts valid GA4 IDs (`G-ABCDEF1234`) and rejects empty strings, non-`G-` prefixes, quotes, angle brackets, whitespace, and overly long strings (`> 34` chars).
  2. `categorizePath` maps `/`, `/docs`, `/docs/setup`, `/privacy`, `/terms`, and unknown paths to their exact category enum values, stripping trailing slashes, query strings, and hashes.

- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/telemetry/website-analytics.test.ts`
  Expected: FAIL because `website/src/lib/analytics-helpers.ts` does not exist.

- [ ] **Step 3: Implement `website/src/lib/analytics-helpers.ts`, `Analytics.astro`, CTA/copy attributes, and `/privacy` opt-out toggle**
  - Create `website/src/lib/analytics-helpers.ts` with `isValidGa4Id`, `categorizePath`, `ALLOWED_COPY_SECTIONS`, `ALLOWED_CTA_TARGETS`, and `GA_OPT_OUT_STORAGE_KEY`.
  - Create `website/src/components/Analytics.astro`:
    - Reads `process.env.GA4_MEASUREMENT_ID || process.env.PUBLIC_GA4_MEASUREMENT_ID || ""` at Astro build time; validates with `isValidGa4Id`; renders nothing when invalid/empty.
    - Inline script checks `navigator.doNotTrack` / `window.doNotTrack` (`"1"` / `"yes"`), `navigator.globalPrivacyControl === true`, and `localStorage.getItem("ghostrail:ga-opt-out") === "1"` (wrapped in `try/catch` for restricted storage).
    - Injects `<script async src="https://www.googletagmanager.com/gtag/js?id=...">`, configures `anonymize_ip: true`, `allow_google_signals: false`, `allow_ad_personalization_signals: false`, `cookie_flags: "SameSite=None;Secure"`.
    - Emits `docs_section_view` (`path_category`, `app_name: "website"`), click delegation for `[data-telemetry-copy]` (`docs_copy_command`) and `[data-telemetry-cta]` (`cta_clicked`), and `copy` delegation on `.docs-article pre` (`docs_copy_command` with allowlisted `docs-<slug>`).
  - Include `<Analytics />` in `website/src/layouts/BaseLayout.astro`.
  - Annotate `#copy-ticket-btn` (`data-telemetry-copy="hero-install"`), `.quickstart-link` (`data-telemetry-cta="hero-quickstart"`), `DocsLayout.astro` `<article>` (`data-doc-slug={doc.slug || "index"}`), and primary links in `Header.astro` and `Footer.astro`.
  - Add an accessible opt-out toggle button (`#ga-opt-out-toggle`) on `website/src/pages/privacy.astro` that reads/writes `"ghostrail:ga-opt-out"` inside `try/catch` and shows current state cleanly.

- [ ] **Step 4: Run unit tests and build website**
  Run: `pnpm vitest run test/telemetry/website-analytics.test.ts && pnpm --dir website build`
  Expected: Unit tests PASS and Astro build succeeds with zero errors.

- [ ] **Step 5: Commit**
  ```bash
  git add website/src/lib/analytics-helpers.ts website/src/components/Analytics.astro website/src/layouts/BaseLayout.astro website/src/layouts/DocsLayout.astro website/src/pages/index.astro website/src/components/Header.astro website/src/components/Footer.astro website/src/pages/privacy.astro test/telemetry/website-analytics.test.ts
  git commit -m "feat(website): add direct async GA4 analytics and /privacy opt-out toggle"
  ```

---

### Task 5: Update privacy documentation, README, and remove obsolete PostHog spec references

**Files:**
- Modify: `docs/privacy.md`
- Modify: `website/src/pages/privacy.astro` (ensure prose matches `docs/privacy.md` and date `2026-12-10`)
- Modify: `README.md` (telemetry/privacy section)
- Remove or mark superseded: `specs/posthog-usage-telemetry.spec.md` (keep as historical or note superseded; link `specs/ga4-usage-telemetry.spec.md`)

**Interfaces:**
- None (documentation sync).

- [ ] **Step 1: Update `docs/privacy.md`, `website/src/pages/privacy.astro`, and `README.md`**
  - Document GA4 as the sole provider across CLI and `ghostrail.dev`, with Google Signals and ad personalization disabled, IP anonymization at ingest, `_ga` cookie disclosure on `ghostrail.dev`, and 14-month retention.
  - Update the CLI event table (`is_tty` as `"true"`/`"false"`, `failed_check_ids` as comma-separated allowlisted check IDs capped at 100 chars, `app_name: "cli"`, `session_id`, `engagement_time_msec`) and website event table (`docs_section_view`, `docs_copy_command`, `cta_clicked`, `app_name: "website"`).
  - Document all opt-out methods (CLI flags/env/config, browser DNT/GPC, `/privacy` toggle, Google Analytics opt-out browser add-on) and maintainer setup (`GA4_MEASUREMENT_ID`, `GA4_MP_API_SECRET`, `.env.local`, and custom dimensions).
  - Mark `specs/posthog-usage-telemetry.spec.md` as superseded by `specs/ga4-usage-telemetry.spec.md`.

- [ ] **Step 2: Verify zero stale PostHog references in user-facing docs and source**
  Run: `grep -rn -i "posthog" src/ docs/privacy.md website/src/ README.md`
  Expected: Zero matches.

- [ ] **Step 3: Commit**
  ```bash
  git add docs/privacy.md website/src/pages/privacy.astro README.md specs/ga4-usage-telemetry.spec.md specs/posthog-usage-telemetry.spec.md docs/superpowers/plans/2026-12-10-ga4-usage-telemetry.md
  git commit -m "docs(privacy): update privacy docs and README for GA4 telemetry"
  ```

---

### Task 6: Add Playwright E2E coverage for website GA4 analytics and run full verification

**Files:**
- Modify: `e2e/website.spec.ts`

**Interfaces:**
- Consumes: `website/src/components/Analytics.astro` (`GA4_MEASUREMENT_ID` build-time env) and `#ga-opt-out-toggle` on `/privacy`.

- [ ] **Step 1: Extend `e2e/website.spec.ts`**
  1. Ensure `beforeAll` builds `website/dist` with `GA4_MEASUREMENT_ID=G-TEST123456` (stubbing `https://www.googletagmanager.com/**` and `https://www.google-analytics.com/**` in Playwright routes so zero real external requests leave the machine) AND add a test confirming an unset `GA4_MEASUREMENT_ID` build renders zero `googletagmanager.com` references in `index.html`.
  2. Assert landing page loads `https://www.googletagmanager.com/gtag/js?id=G-TEST123456`, queues `config` with `{ anonymize_ip: true, allow_google_signals: false, allow_ad_personalization_signals: false }`, and queues `docs_section_view` (`path_category: "home"`, `app_name: "website"`).
  3. Assert clicking `#copy-ticket-btn` queues `docs_copy_command` (`section: "hero-install"`, `app_name: "website"`) and clicking `.quickstart-link` queues `cta_clicked` (`target: "hero-quickstart"`, `app_name: "website"`).
  4. Assert `navigator.doNotTrack = "1"`, `navigator.globalPrivacyControl = true`, and clicking `#ga-opt-out-toggle` on `/privacy` (which writes `localStorage["ghostrail:ga-opt-out"] = "1"`) each prevent `gtag.js` from loading on navigation with zero requests to `googletagmanager.com`.
  5. Assert `/privacy/` renders the GA4 disclosure and links to `/docs/privacy`, and `/privacy.md` mentions Google Analytics 4.

- [ ] **Step 2: Run full local verification suite**
  ```bash
  pnpm lint
  pnpm typecheck
  pnpm test:unit
  pnpm test:e2e
  pnpm build
  ```
  Expected: All five commands exit 0 with zero errors.

- [ ] **Step 3: Commit**
  ```bash
  git add e2e/website.spec.ts
  git commit -m "test(e2e): verify website GA4 analytics, DNT/GPC suppression, and /privacy toggle"
  ```

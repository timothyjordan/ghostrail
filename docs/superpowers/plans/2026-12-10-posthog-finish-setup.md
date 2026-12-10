# PostHog Setup Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Activate live anonymous PostHog usage telemetry for both the Ghostrail CLI and `ghostrail.dev`, align `/privacy` with `docs/privacy.md`, and verify the end-to-end pipeline with unit and Playwright E2E tests.

**Architecture:** Configure the public US Cloud PostHog write key in the existing zero-dependency CLI telemetry client, add a matching zero-dependency cookieless browser client in `website/src/lib/telemetry.ts` that posts allowlisted events directly to `https://us.i.posthog.com/capture/`, and synchronize both the HTML (`/privacy`) and Markdown (`docs/privacy.md`) privacy documentation.

**Tech Stack:** TypeScript, Node 22 native `fetch`, Astro 5 static site (`website/`), Vitest, Playwright, Biome.

**Spec:** `specs/posthog-usage-telemetry.spec.md`

## Global Constraints

- Zero new runtime npm dependencies in either root `package.json` or `website/package.json`.
- Target PostHog US Cloud ingest host `https://us.i.posthog.com/capture/` with public write key `phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6`.
- Zero PII, zero cookies, zero `localStorage`/`sessionStorage`, zero persistent cross-session browser identifiers, and `$ip: null` on every event.
- Browser client honors `navigator.doNotTrack` (`"1"` / `"yes"`) and `navigator.globalPrivacyControl === true` with zero outbound requests.
- Plain, direct English with no em dashes or spaced hyphens as sentence punctuation in docs and copy.

## Review Focus

- Existing CLI unit tests must continue to make zero real outbound requests (`test/setup.ts` sets `GHOSTRAIL_TELEMETRY=0`) even after `DEFAULT_POSTHOG_KEY` is populated.
- Website `$pageview` events on URLs with `?token=secret&utm=x#anchor` must strip query string and hash from both `$pathname` and `$current_url`.
- Website client must never write to `document.cookie`, `localStorage`, or `sessionStorage`, and must silently ignore offline or failed `fetch` calls without throwing page errors.
- `e2e/website.spec.ts` currently skips rebuilding `website/dist` if `index.html` already exists; rebuild `website/dist` before running Playwright so E2E tests always exercise current source.
- `/privacy` (HTML) and `/docs/privacy` (`docs/privacy.md`) must stay accurate and consistent with the actual cookieless implementation.

---

### Task 1: Configure `DEFAULT_POSTHOG_KEY` in the CLI and verify unit tests

**Files:**
- Modify: `src/telemetry/client.ts:8-15`
- Test: `test/telemetry/client.test.ts`

**Interfaces:**
- Produces: `DEFAULT_POSTHOG_KEY = "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6"` and `DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com"` in `src/telemetry/client.ts`.

- [ ] **Step 1: Write failing unit test in `test/telemetry/client.test.ts`**
  Add a test inside `describe("createTelemetrySession", ...)` asserting that calling `createTelemetrySession` without `GHOSTRAIL_POSTHOG_KEY` in `env` returns a `PostHogTelemetryClient` that posts with `DEFAULT_POSTHOG_KEY` (`phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6`) to `https://us.i.posthog.com/capture/`, while still allowing `GHOSTRAIL_POSTHOG_KEY=""` to disable sending.

- [ ] **Step 2: Run unit test to verify it fails**
  Run: `pnpm vitest run test/telemetry/client.test.ts`
  Expected: FAIL because `DEFAULT_POSTHOG_KEY` is still `""`.

- [ ] **Step 3: Update `DEFAULT_POSTHOG_KEY` in `src/telemetry/client.ts`**
  Set `export const DEFAULT_POSTHOG_KEY = "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6";` and update the JSDoc comment.

- [ ] **Step 4: Run unit tests to verify pass**
  Run: `pnpm vitest run test/telemetry/client.test.ts test/cli/telemetry.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/telemetry/client.ts test/telemetry/client.test.ts
  git commit -m "feat(telemetry): configure public PostHog project write key for CLI"
  ```

---

### Task 2: Add zero-dependency cookieless PostHog client to `ghostrail.dev`

**Files:**
- Create: `website/src/lib/telemetry.ts`
- Modify: `website/src/layouts/BaseLayout.astro`
- Modify: `website/src/layouts/DocsLayout.astro`
- Modify: `website/src/pages/index.astro`
- Modify: `website/src/components/Header.astro`
- Modify: `website/src/components/Footer.astro`

**Interfaces:**
- Produces:
  - `POSTHOG_HOST = "https://us.i.posthog.com"`
  - `POSTHOG_KEY = "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6"`
  - `isTrackingSuppressed(nav?: NavigatorLike): boolean`
  - `sanitizePathname(pathname: string): string`
  - `trackWebEvent(event: WebTelemetryEvent): void`
  - `initWebTelemetry(): void`

- [ ] **Step 1: Create `website/src/lib/telemetry.ts`**
  Implement the zero-dependency cookieless browser client:
  - Ephemeral in-memory random UUID v4 generated once per page load (fallback using `crypto.getRandomValues` if `crypto.randomUUID` is unavailable). Never reads or writes cookies, `localStorage`, or `sessionStorage`, and never falls back to browser storage.
  - `isTrackingSuppressed()` returns `true` when `navigator.doNotTrack` is `"1"` or `"yes"` (case-insensitive) or `(navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true`.
  - Allowlisted events only:
    - `$pageview`: `{ $ip: null, $process_person_profile: false, $pathname, $current_url: origin + pathname, $host }` (query string and hash strictly stripped).
    - `docs_copy_command`: `{ $ip: null, $process_person_profile: false, section }` where `section` is coerced against a static allowlist (`hero-install`, `docs-index`, `docs-setup`, `docs-config`, `docs-ticks`, `docs-backends`, `docs-board`, `docs-privacy`, `other`).
    - `cta_clicked`: `{ $ip: null, $process_person_profile: false, target }` where `target` is coerced against a static allowlist (`hero-quickstart`, `header-docs`, `header-ticks`, `header-backends`, `header-roadmap`, `header-github`, `header-llms`, `footer-github`, `footer-privacy`, `other`).
  - Sends via `fetch(`${POSTHOG_HOST}/capture/`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })`, silently catching all network errors.
  - `initWebTelemetry()` sends one `$pageview`, attaches click delegation for `[data-telemetry-cta]` elements, and attaches `copy` event delegation on `.docs-article pre` elements (using `article[data-doc-slug]`).
  - Exposes `window.__ghostrailTrackCopy(section)` (or exported `trackCopyCommand(section)`) for `#copy-ticket-btn` on the landing page.

- [ ] **Step 2: Wire `initWebTelemetry()` in `website/src/layouts/BaseLayout.astro`**
  Import and call `initWebTelemetry()` in an Astro `<script>` block so every page on `ghostrail.dev` loads it automatically.

- [ ] **Step 3: Annotate CTAs and copy hooks**
  - `website/src/pages/index.astro`: fire `docs_copy_command` (`section: "hero-install"`) inside `#copy-ticket-btn` click handler, and add `data-telemetry-cta` attributes to the top nav links and `.quickstart-link` (`hero-quickstart`).
  - `website/src/layouts/DocsLayout.astro`: add `data-doc-slug={doc.slug || "index"}` on `<article class="docs-article prose">`.
  - `website/src/components/Header.astro` and `website/src/components/Footer.astro`: add static `data-telemetry-cta` attributes on primary links (`header-docs`, `header-backends`, `header-roadmap`, `header-github`, `header-llms`, `footer-github`, `footer-privacy`).

- [ ] **Step 4: Build website to confirm Astro compilation succeeds**
  Run: `pnpm --dir website build`
  Expected: Build completes cleanly with 0 errors.

- [ ] **Step 5: Commit**
  ```bash
  git add website/src/lib/telemetry.ts website/src/layouts/BaseLayout.astro website/src/layouts/DocsLayout.astro website/src/pages/index.astro website/src/components/Header.astro website/src/components/Footer.astro
  git commit -m "feat(website): add zero-dependency cookieless PostHog telemetry"
  ```

---

### Task 3: Synchronize Privacy HTML, Markdown, and Spec

**Files:**
- Modify: `docs/privacy.md`
- Modify: `website/src/pages/privacy.astro`
- Modify: `specs/posthog-usage-telemetry.spec.md`

- [ ] **Step 1: Update `docs/privacy.md`**
  Update the `## Website telemetry (\`ghostrail.dev\`)` section to accurately document:
  - Zero-dependency cookieless, memory-only PostHog `/capture/` client (no cookies, no `localStorage`, no `sessionStorage`, no fallback to browser storage, no persistent cross-session identifiers).
  - Fresh ephemeral in-memory UUID v4 per page load, `$ip: null`, `$process_person_profile: false`, no autocapture, no session recording, and strict `Do Not Track` + `Global Privacy Control` suppression.
  - Note that if `posthog-js` is ever adopted in the future, it must enforce both `cookieless_mode: "always"` and `persistence: "memory"` (with `person_profiles: "never"`).

- [ ] **Step 2: Update `website/src/pages/privacy.astro`**
  - Update the `Last updated` date (`2026-12-10`) and `<BaseLayout>` `lastUpdated` prop.
  - Add an `Anonymous usage telemetry` section covering both the CLI (default-on interactive non-CI runs with one-time notice, `ghostrail telemetry disable`, `DO_NOT_TRACK=1`, `GHOSTRAIL_TELEMETRY=0`, `[telemetry] enabled = false`) and `ghostrail.dev` (zero-dependency cookieless memory-only client, no cookies/`localStorage`/`sessionStorage`, no persistent cross-session identifiers, respects DNT/GPC, `$ip: null`, IP discard + GeoIP disabled + 12-month retention in PostHog).
  - Link directly to `/docs/privacy` for the complete allowlisted event table.

- [ ] **Step 3: Update `specs/posthog-usage-telemetry.spec.md`**
  Align the `### \`ghostrail.dev\` website telemetry` bullet list with the zero-dependency cookieless memory-only implementation and the `cookieless_mode: "always"` + `persistence: "memory"` invariant if `posthog-js` is used.

- [ ] **Step 4: Commit**
  ```bash
  git add docs/privacy.md website/src/pages/privacy.astro specs/posthog-usage-telemetry.spec.md
  git commit -m "docs(privacy): sync website /privacy page and docs/privacy.md with cookieless telemetry"
  ```

---

### Task 4: Add Playwright E2E tests and run full verification

**Files:**
- Modify: `e2e/website.spec.ts`

- [ ] **Step 1: Add Playwright E2E telemetry verification in `e2e/website.spec.ts`**
  1. Ensure `beforeAll` always rebuilds `website/dist` (or ensure tests run against freshly built `website/dist`).
  2. Add a test verifying:
     - Intercepting `https://us.i.posthog.com/capture/` on `/?token=secret#frag` captures `$pageview` with `$pathname: "/"`, `$current_url` ending with `/` (no `?token=secret`, no `#frag`), `$ip: null`, `$process_person_profile: false`, and `api_key === "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6"`.
     - Clicking `#copy-ticket-btn` emits `docs_copy_command` with `{ section: "hero-install", $ip: null }`.
     - Clicking a CTA (`[data-telemetry-cta="hero-quickstart"]`) emits `cta_clicked` with `{ target: "hero-quickstart", $ip: null }`.
     - `document.cookie`, `localStorage.length`, and `sessionStorage.length` remain empty.
  3. Add a test verifying that when `navigator.doNotTrack = "1"` (and separately `navigator.globalPrivacyControl = true`), zero requests are sent to `https://us.i.posthog.com/capture/`.
  4. Assert `/privacy/` renders the telemetry disclosure and links to `/docs/privacy`.

- [ ] **Step 2: Run full local verification suite**
  ```bash
  pnpm --dir website build
  pnpm lint
  pnpm typecheck
  pnpm test:unit
  pnpm test:e2e
  pnpm build
  ```
  Expected: All commands exit 0 with zero errors.

- [ ] **Step 3: Commit**
  ```bash
  git add e2e/website.spec.ts docs/superpowers/plans/2026-12-10-posthog-finish-setup.md
  git commit -m "test(e2e): verify cookieless website telemetry and privacy disclosure"
  ```

# Spec: automated CLI releases and GitHub Releases with `release-please`

Source of intent: TJ-2370. Written before implementation.

## Problem

Today, cutting a `ghostrail` release requires manually creating a release PR to bump `package.json` and update `CHANGELOG.md`, merging it, and manually pushing a `v*` git tag to trigger `.github/workflows/release.yml`. In addition, `.github/workflows/release.yml` only publishes to npm and does not create a GitHub Release, leaving the repository's Releases sidebar stuck on `v0.26.0` even though `0.30.0` is published on npm.

At the same time, merges to `main` that only touch non-CLI directories (such as `website/`, `docs/`, `specs/`, `test/`, or `e2e/`) should not propose a new npm package release.

## Approaches considered

1. **Manifest-mode `release-please` inside `.github/workflows/release.yml` with `exclude-paths` and `RELEASE_PLEASE_TOKEN` (selected):**
   - Runs `googleapis/release-please-action` (`v5.0.4`, Node 24, pinned by commit SHA) on pushes to `main`.
   - Excludes non-CLI directories so website, docs, spec, test, and repo-config merges do not open or update a release PR.
   - Preserves the human merge gate: `release-please` opens/updates a Release PR, and merging that PR creates the `vX.Y.Z` tag, creates the GitHub Release, and runs the `publish` job in the same `release.yml` workflow so npm Trusted Publishing (OIDC) continues to work without npmjs.com reconfiguration.
   - Uses `${{ secrets.RELEASE_PLEASE_TOKEN || github.token }}` so once `RELEASE_PLEASE_TOKEN` (a fine-grained PAT scoped to `timothyjordan/ghostrail` with `Contents: Read and write` and `Pull requests: Read and write`) is configured, `CI / build` and `roborev` run automatically on Release Please PRs without bypassing `Protect main`.
2. **Immediate zero-click publish on every CLI merge to `main`:** Rejected because it auto-commits directly to protected `main`, cuts a separate npm release for every individual PR merged in quick succession, and skips human/CI review of generated release notes.
3. **Separate `release-please.yml` workflow plus existing tag-triggered `release.yml`:** Rejected because tags pushed with `GITHUB_TOKEN` do not trigger downstream workflows, and splitting publish away from `release-please` adds unnecessary cross-workflow coordination when npm Trusted Publishing is already bound to `release.yml`.

## Configuration surface

### `release-please-config.json`

Root manifest configuration validated against `https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json`:

- `bootstrap-sha`: `"994e474cbb8cd8f0ecc5f6d3d91ac81f50db8f33"` (the `v0.30.0` commit on `main`, so `release-please` only considers commits after `v0.30.0` on its initial run).
- `bump-minor-pre-major`: `true` (pre-1.0 breaking changes bump minor instead of jumping to `1.0.0`; `feat:` bumps minor and `fix:` bumps patch).
- `include-component-in-tag`: `false` and `include-v-in-tag`: `true` (preserves `vX.Y.Z` tags matching existing releases `v0.1.0` through `v0.30.0`).
- `packages["."]`:
  - `release-type`: `"node"` (updates `package.json`, `CHANGELOG.md`, and `.release-please-manifest.json`).
  - `package-name`: `"ghostrail"`.
  - `exclude-paths`: `[".agents", ".claude", ".github", ".impeccable", "docs", "e2e", "prompts", "specs", "test", "website"]` (every non-CLI top-level directory excluded so commits touching only those paths do not trigger a CLI release PR).

### `.release-please-manifest.json`

- Tracks the root package version: `{ ".": "0.30.0" }`, formatted with 2-space indentation and a trailing newline to match `biome.json`.

## Workflow behavior (`.github/workflows/release.yml`)

- **Triggers:**
  - `push` to `branches: [main]` (runs `release-please`, and runs `publish` only when `release-please` creates a release).
  - `workflow_dispatch` with required `tag` input (`vX.Y.Z`) as a manual fallback (skips `release-please` and runs `publish` directly).
  - Intentionally does **not** trigger on `push: tags: ["v*"]`: because `RELEASE_PLEASE_TOKEN` is a PAT, a `v*` tag trigger would launch a second, duplicate `publish` run alongside the chained `publish` job.
- **Concurrency:** `group: release-${{ github.event_name }}-${{ inputs.tag || github.ref }}`, `cancel-in-progress: false` so back-to-back merges to `main` serialize cleanly without racing Release PR updates or tag creation.
- **Least-privilege permissions:**
  - Top-level `permissions: {}`.
  - `release-please` job: `permissions: { contents: write, pull-requests: write }` (no `id-token: write`).
  - `publish` job: `permissions: { contents: read, id-token: write }` (no `contents: write` or `pull-requests: write`).
- **`release-please` job:**
  - Runs only when `github.event_name == 'push' && github.ref == 'refs/heads/main'`.
  - Uses `googleapis/release-please-action@27f1e904f8f8f51ba798e71484ab92895a74d0dc` (`v5.0.4`).
  - Passes `token: ${{ secrets.RELEASE_PLEASE_TOKEN || github.token }}`.
  - Exposes outputs `release_created` (`steps.release.outputs.release_created`) and `tag_name` (`steps.release.outputs.tag_name`).
- **`publish` job:**
  - `needs: [release-please]`.
  - Runs when `!failure() && !cancelled() && (github.event_name == 'workflow_dispatch' || (needs.release-please.result == 'success' && needs.release-please.outputs.release_created == 'true'))`.
  - Checks out `ref: ${{ needs.release-please.outputs.tag_name || inputs.tag }}`.
  - Verifies `TAG_NAME` (`${{ needs.release-please.outputs.tag_name || inputs.tag }}`) equals `v<package.json version>`.
  - Preserves all existing checks and secrets: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm build` (with `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET`), package-content verification, and `npm publish --provenance --access public` via OIDC Trusted Publishing.

## Verification

Unit test (`test/release/release-please-config.test.ts`) verifies:
- `release-please-config.json` and `.release-please-manifest.json` parse cleanly and match `package.json` version alignment and tag settings (`include-component-in-tag: false`, `include-v-in-tag: true`, `bump-minor-pre-major: true`, `release-type: "node"`).
- Every non-CLI top-level directory (`website`, `docs`, `specs`, `test`, `e2e`, `prompts`, `.github`, `.agents`, `.claude`, `.impeccable`) is excluded, and no shipped CLI directory (`src`, `assets`, `templates`, `skill`, `docker`, `scripts`) is excluded.
- `.github/workflows/release.yml` keeps `id-token: write` scoped to the `publish` job, keeps `contents: write` / `pull-requests: write` scoped to the `release-please` job, pins `googleapis/release-please-action` to a 40-character commit SHA, preserves GA4 secrets, avoids duplicate PAT `push: tags` triggers, and supports both `release-please` and manual `workflow_dispatch` publishes.

## Operator setup (one-time on GitHub)

Add a repository Actions secret named `RELEASE_PLEASE_TOKEN` on `timothyjordan/ghostrail` containing a fine-grained personal access token scoped only to `timothyjordan/ghostrail` with:
- **Contents:** Read and write
- **Pull requests:** Read and write

With `RELEASE_PLEASE_TOKEN` configured, PRs opened by `release-please` automatically trigger `CI / build` and `roborev`, satisfying `Protect main` without admin bypass.

## Non-goals and unaffected behavior

- No changes to the Ghostrail CLI runtime, `[release]` pass (`src/release/release.ts`), or `ghostrail self-update`.
- No retroactive creation of GitHub Releases for `v0.27.0` through `v0.30.0` (can be created separately if desired).
- `package.json` `"files"` is unchanged; `release-please-config.json` and `.release-please-manifest.json` are not shipped in the npm tarball.

# Release Please Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automate CLI release PRs, `vX.Y.Z` tags, GitHub Releases, and OIDC npm publishing on CLI-affecting merges to `main` using `release-please` in manifest mode while skipping website/docs/test-only merges.

**Architecture:** Add root `release-please-config.json` and `.release-please-manifest.json` pinned at `0.30.0` (`bootstrap-sha` = `v0.30.0`), with `exclude-paths` covering all non-CLI directories. Split `.github/workflows/release.yml` into a least-privilege `release-please` job (triggered on `push` to `main`, using `RELEASE_PLEASE_TOKEN` with `github.token` fallback) and the existing OIDC `publish` job (triggered when `release-please` creates a release or on manual `workflow_dispatch` with a `tag` input, avoiding duplicate PAT `push: tags` triggers).

**Tech Stack:** GitHub Actions, `googleapis/release-please-action` (`v5.0.4`, Node 24), npm Trusted Publishing (OIDC), Vitest, Biome.

**Spec:** `specs/release-please.spec.md`

## Global Constraints

- Pin `googleapis/release-please-action` to its 40-char commit SHA (`27f1e904f8f8f51ba798e71484ab92895a74d0dc` for `v5.0.4`).
- Keep `publish` inside `.github/workflows/release.yml` so npm Trusted Publishing (OIDC) stays bound to `release.yml`.
- Keep least-privilege job permissions: workflow-level `permissions: {}`, `release-please` job gets `contents: write` and `pull-requests: write` (no `id-token: write`), `publish` job gets `contents: read` and `id-token: write`.
- Preserve `GA4_MEASUREMENT_ID` and `GA4_MP_API_SECRET` env wiring on `Build` and `Publish to npm`.
- Format all JSON files with 2-space indentation and trailing newline so `pnpm lint` (`biome check .`) passes on every generated Release Please PR.
- Include DCO `Signed-off-by` trailers (`git commit -s`) on all commits per `CONTRIBUTING.md`.

## Review Focus

- `exclude-paths` in `release-please` uses directory prefix matching (`file.indexOf(path + "/") === 0`); every non-CLI top-level directory (`website`, `docs`, `specs`, `test`, `e2e`, `prompts`, `.github`, `.agents`, `.claude`, `.impeccable`) must be listed without trailing slashes, and no shipped CLI directory (`src`, `assets`, `templates`, `skill`, `docker`, `scripts`) may be excluded.
- Because `RELEASE_PLEASE_TOKEN` is a PAT, `.github/workflows/release.yml` must NOT trigger on `push: tags: ["v*"]`, or creating a release tag would fire a duplicate `publish` run alongside the chained `publish` job. Use `workflow_dispatch` with a required `tag` input as the manual fallback instead.
- Manual `workflow_dispatch` runs skip `release-please`; the `publish` job's `if:` condition must use `!failure() && !cancelled()` rather than default `success()` so skipped `release-please` does not skip `publish`.
- Checkout in `publish` must check out `needs.release-please.outputs.tag_name || inputs.tag` so `release-please`'s newly created tag (and matching `package.json`) is checked out rather than a moving `main` ref.
- `Verify tag matches package.json version` must check `TAG_NAME` (`needs.release-please.outputs.tag_name || inputs.tag`) equals `"v$pkg"` instead of `GITHUB_REF_NAME`, because on `push` to `main` `GITHUB_REF_NAME` is `"main"`, not `"v0.31.0"`.
- `bootstrap-sha` must be the exact 40-char commit SHA of `v0.30.0` (`994e474cbb8cd8f0ecc5f6d3d91ac81f50db8f33`) and `.release-please-manifest.json` must match `package.json` (`0.30.0`) so merging this PR does not re-release `0.30.0`.

---

### Task 1: Add release-please configuration, manifest, workflow, and tests

**Files:**
- Create: `release-please-config.json`
- Create: `.release-please-manifest.json`
- Modify: `.github/workflows/release.yml`
- Test: `test/release/release-please-config.test.ts`

**Interfaces:**
- Consumes: `package.json` (`version`, `files`), `CHANGELOG.md` (`## [x.y.z]` headers), `.github/workflows/release.yml` secrets (`RELEASE_PLEASE_TOKEN`, `GA4_MEASUREMENT_ID`, `GA4_MP_API_SECRET`).
- Produces: manifest-mode `release-please` config and updated two-job `.github/workflows/release.yml` (`release-please` -> `publish`).

- [ ] **Step 1: Write the failing test**

Create `test/release/release-please-config.test.ts` asserting:
- `release-please-config.json` exists, has `bootstrap-sha` matching a 40-char hex SHA, `bump-minor-pre-major: true`, `include-component-in-tag: false`, `include-v-in-tag: true`, and `packages["."]` with `release-type: "node"`, `package-name: "ghostrail"`, and exact `exclude-paths` covering all non-CLI directories while not excluding any shipped CLI directory.
- `.release-please-manifest.json` exists and `manifest["."]` equals `package.json` `version`.
- `.github/workflows/release.yml` triggers on `branches: [main]` and `workflow_dispatch` (and does NOT trigger on `tags: ["v*"]`), sets top-level `permissions: {}`, scopes `contents: write` / `pull-requests: write` to `release-please` and `contents: read` / `id-token: write` to `publish`, pins `googleapis/release-please-action` to a 40-char SHA, passes `secrets.RELEASE_PLEASE_TOKEN || github.token`, handles skipped `release-please` on `workflow_dispatch` (`!failure() && !cancelled()`), checks out `needs.release-please.outputs.tag_name || inputs.tag`, verifies `TAG_NAME` against `package.json`, and preserves GA4 secrets.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/release/release-please-config.test.ts`
Expected: FAIL (missing `release-please-config.json`, `.release-please-manifest.json`, and un-updated `.github/workflows/release.yml`).

- [ ] **Step 3: Create `release-please-config.json` and `.release-please-manifest.json`, and update `.github/workflows/release.yml`**

Implement the exact configuration and workflow specified in `specs/release-please.spec.md`.

- [ ] **Step 4: Run tests and full repo checks**

Run:
- `pnpm exec vitest run test/release/release-please-config.test.ts`
- `pnpm lint`
- `pnpm typecheck`
- `pnpm build`
- `pnpm test:unit`
- `pnpm test:e2e`

Expected: All pass with 0 errors.

- [ ] **Step 5: Commit atomically with DCO sign-off, push, and open PR**

Commit spec + plan, then commit release-please config + workflow + tests with `git commit -s`, push `ci/release-please`, open PR referencing `TJ-2370`, move `TJ-2370` to `In Review`, and monitor `CI` and `roborev` until green.

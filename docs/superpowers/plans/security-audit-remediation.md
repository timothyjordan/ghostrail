# Implementation Plan: Security Audit Remediation

**Spec:** `specs/security-audit-remediation.spec.md`
**Linear:** `TJ-2158` (Waves: `TJ-2159`, `TJ-2160`, `TJ-2161`, `TJ-2162`, `TJ-2163`, `TJ-2164`, `TJ-2165`)
**Branch:** `security/audit-remediation`
**Goal:** Remediate all 25 confirmed security audit findings (11 High, 12 Medium, 2 Low) and 2 locally fixable hardening leads in priority order, with unit, adversarial, and Playwright E2E regression tests for every fix.

## Execution Strategy

Execute the 7 waves in strict priority order (High -> Medium -> Low). Within each wave, delegate independent module fixes and regression tests to parallel subagents where files do not overlap. After each wave:
1. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (and `pnpm test:e2e` for UI/HTTP changes).
2. Commit atomically referencing the wave's Linear issue ID (`TJ-2159` through `TJ-2165`).
3. Move the wave's Linear issue through `Todo` -> `In Progress` -> `In Review`.

## Tasks

### Task 1 / Wave 1 (High, `TJ-2159`): Host Execution and Repo Config Trust Boundary
- **Files:** `src/secrets/load.ts`, `src/config/load.ts`, `src/config/deployment.ts`, `src/cli/commands.ts`, `src/backend/policy.ts`, `src/backend/attach.ts`, `src/factory/checkout.ts`, `src/backend/local-worktree.ts`, `src/backend/container.ts`
- **Tests:** `test/secrets/load.test.ts`, `test/config/deployment-and-fork-guard.test.ts`, `test/backend/policy.test.ts`, `test/backend/git-arg-injection.test.ts` (new), `test/doctor/probes.test.ts`
- **Steps:**
  1. Restrict repo `.ghostrail.env` keys in `loadEnvOverrides` to `ALLOWED_REPO_ENV_KEYS`.
  2. Run `checkForkSafety` before `runDoctor` live probes in `cmdDoctor`.
  3. Strip/reject repo-layer `agent.binary` and `agent.extra_args` in `loadLayeredConfigForRepo`; update `checkIsolationPolicy` so it never warns against `container`.
  4. Reject leading `-` in `validateFactory` (`source`, `base_branch`) and `fetchBranchArgs`/`checkout` helpers; add `--` terminators to all `git clone` and `git fetch` commands.

### Task 2 / Wave 2 (High, `TJ-2160`): Host File Read/Write and Symlink Containment
- **Files:** `src/config/load.ts`, `src/global/store.ts`, `src/global/stage.ts`, `src/agent/runner.ts`, `src/triage/engine.ts`, `src/backend/fs.ts`
- **Tests:** `test/global/artifact-traversal.test.ts` (new), `test/agent/prompt-and-symlink.test.ts` (new)
- **Steps:**
  1. Enforce safe single-segment artifact names in `validateArtifacts`, `GlobalStore.readArtifact`, and `stageArtifacts` with resolved-path containment checks.
  2. Enforce relative, non-traversing prompt paths in `validateAgent`/stage validators and resolved-path containment in `HeadlessAgentRunner.readPrompt`.
  3. Reject symlinks and traversal in `writeWorkspaceFile` (atomic temp-file + `mv`) and `readWorkspaceFile` (in both `runner.ts` and `triage/engine.ts`) with `head -c 1048576` and `timeoutMs: 10_000`.

### Task 3 / Wave 3 (High, `TJ-2161`): External Author Authorization on GitHub and Linear Inputs
- **Files:** `src/publish/gh.ts`, `src/publish/githost.ts`, `src/respond/select.ts`, `src/respond/respond.ts`, `src/respond/green-gate.ts`, `src/source/github.ts`
- **Tests:** `test/respond/select.test.ts`, `test/respond/green-gate.test.ts`, `test/source/github.test.ts`
- **Steps:**
  1. Parse and carry `authorAssociation` in `GhHost.listComments` / `parseCommentList`; filter untrusted associations in `selectNewComments`; run `deps.gate` before `commitAndPush` in `routeRespond` when configured.
  2. Split exact author login matching (`matchesReviewerLogin`) from check-name matching in `src/respond/green-gate.ts`; skip formal review findings when `config.reviewers.length === 0`.
  3. Request `authorAssociation` in `ghIssueListArgs` and filter untrusted external issues/comments in `parseGitHubIssues` and `parseGitHubComments`.

### Task 4 / Wave 4 (High, `TJ-2162`): Secret Isolation and Redaction
- **Files:** `src/backend/docker.ts`, `src/backend/container.ts`, `src/factory/build.ts`, `src/secrets/known.ts`, `src/loop/engine.ts`, `src/respond/respond.ts`, `src/release/release.ts`
- **Tests:** `test/backend/dockerArgs.adversarial.test.ts`, `test/factory/forward-env.test.ts`, `test/secrets/outcome-redaction.test.ts` (new)
- **Steps:**
  1. Emit `-e KEY` (name only) in `dockerExecArgs` and pass values via `spawnCollect` `env` option in `ContainerBackend.exec`/`stream`.
  2. Remove `LINEAR_API_KEY` from container forwarding; scope container env so `CommandGate` and file helpers receive no secrets, agent runs receive only connector `authEnvVars`, and push commands receive `GH_TOKEN`/`GITHUB_TOKEN`.
  3. Apply `redactSecrets` to all agent outcome fields (`summary`, `testPlan`, `questions`, `error`, `reason`) and caught errors before `emitEvent`, tracker comments, PR bodies, and PR comments; pass `ctx.secrets` to `CommandGate` in `buildRespondDeps`.

### Task 5 / Wave 5 (Medium, `TJ-2163`): HTTP and Client UI Security Controls
- **Files:** `src/board/page.ts`, `src/board/server.ts`, `src/dashboard/routes.ts`, `src/dashboard/server.ts`, `src/dashboard/page.ts`, `src/dashboard/review-page.ts`
- **Tests:** `test/board/server.test.ts`, `test/dashboard/isCrossOriginWrite.adversarial.test.ts`, `test/dashboard/createDashboardServer.adversarial.test.ts`, `e2e/board-*.spec.ts`, `e2e/dashboard-*.spec.ts`
- **Steps:**
  1. Escape single quotes (`'` -> `&#39;`) in `src/board/page.ts` `esc()`.
  2. Strengthen `isCrossOriginWrite` in `src/dashboard/routes.ts` to validate `Origin` against `Host` and enforce `application/json` / same-origin checks; apply it to `createBoardServer` mutating routes (`POST /api/control`, `POST /api/runs/:id/queue-ci-fix`) and update inline UI `fetch()` calls to send `Content-Type: application/json` where needed.
  3. Add `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` on Board and Dashboard HTML responses.

### Task 6 / Wave 6 (Medium, `TJ-2164`): Markers, Budgets, Fan-out, Buffers, Symlinks, and Local Permissions
- **Files:** `src/respond/respond.ts`, `src/loop/recurrence.ts`, `src/loop/engine.ts`, `src/source/linear.ts`, `src/triage/engine.ts`, `src/triage/plan.ts`, `src/backend/proc.ts`, `src/backend/types.ts`, `src/vendor/skilltend/plan.ts`, `src/vendor/skilltend/apply.ts`, `src/service/manager.ts`, `src/backend/local-worktree.ts`, `src/backend/container.ts`
- **Tests:** Existing and new unit tests covering each invariant.
- **Steps:**
  1. Verify `selfLogins` authorship for green-gate markers and recurrence markers.
  2. Query `user { id email displayName }` in `ISSUE_COMMENTS_QUERY` and bind `comment.author` to immutable `email` / `id`.
  3. Wire `createRunBudget` into `respondTick` and `triageTick` and cap `respondTick` with `maxItemsPerRun`.
  4. Enforce `MAX_TRIAGE_SUB_ISSUES = 20` and deduplicate `dependsOn` in `parseTriagePlan`.
  5. Enforce default `maxBufferBytes` (16 MiB) in `spawnCollect`.
  6. Fix `planFile` branch order (`isSymlink && !force` before `current === null`) and walk ancestor dirs in `planTargets`.
  7. Enforce `0o700`/`0o600` in `writeUnitFile`; use `mkdtemp` (owner-only `0o700`) for `/tmp` workspaces in `LocalWorktreeBackend` and `ContainerBackend`.

### Task 7 / Wave 7 (Low, `TJ-2165`): Doctor Docker Argv and Self-Update Integrity
- **Files:** `src/doctor/probes.ts`, `src/cli/commands.ts`
- **Tests:** `test/doctor/probes.test.ts`, `test/cli/self-update.test.ts` (new)
- **Steps:**
  1. Change `dockerEnvFlags` in `src/doctor/probes.ts` to pass `-e KEY` and supply values via `execOptions.env`.
  2. Pin `--registry=https://registry.npmjs.org/` and `cwd: tmpdir()` in `registryLatestVersion` and `npmInstallGlobalResult`; enforce semver parsing and strictly-greater version check (`compareSemver(latest, current) > 0`) in `cmdSelfUpdate` and `maybeSelfUpdateAndRestart`.

## Verification

Before committing each wave and before opening the PR:
```bash
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:e2e
pnpm build
```

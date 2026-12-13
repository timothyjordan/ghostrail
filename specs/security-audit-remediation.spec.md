# Spec: Security Audit Remediation

Source of intent: TJ-2158 (sub-issues TJ-2159 through TJ-2165). Written before implementation based on the full standard-profile security audit of commit `68e2320fec4c62c257d76d32b7ddb5678706d266`.

## Problem

The security audit confirmed 25 vulnerabilities (11 High, 12 Medium, 2 Low) and 2 locally remediable hardening leads across repository config loading, workspace file handling, GitHub/Linear input authorization, container secret forwarding, HTTP/UI controls, spend/resource bounds, and local file permissions.

This specification defines the security invariants that every remediation wave must enforce as a black-box contract.

## Wave 1: Host Execution and Repository Config Trust Boundary (TJ-2159)

1. **Repository `.ghostrail.env` allowlist:** `loadEnvOverrides` must only accept an explicit allowlist of known credential and ghostrail-specific keys from `<repo>/.ghostrail.env` (`DEFAULT_FORWARD_ENV`: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `MUSE_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `LINEAR_API_KEY`, plus `GHOSTRAIL_BOARD_TOKEN` and `GHOSTRAIL_SELF_LOGINS`). Execution and path control variables (`PATH`, `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `GIT_*`, `GHOSTRAIL_HOME`, `XDG_*`, `HOME`, `HTTP_PROXY`, `HTTPS_PROXY`) in `<repo>/.ghostrail.env` must be rejected and never applied to `process.env`.
2. **Fork-safety before `ghostrail doctor` probes:** `cmdDoctor` must evaluate `checkForkSafety` before running live agent or container probes.
3. **Repo config cannot override host executable paths or arbitrary CLI flags:** Repository-committed `ghostrail.toml` must not set `[agent].binary` or `[agent].extra_args` when loaded via layered repo config (only operator-owned global `settings.toml` or per-repo deployment `config.toml` may supply `binary` and `extra_args`). Direct `parseConfig` / config validation remains intact for operator-supplied configs, while `loadLayeredConfigForRepo` strips/rejects repo-layer `agent.binary` and `agent.extra_args`. `checkIsolationPolicy` must not emit a warning recommending `local-worktree` over `container`.
4. **Git option terminators and leading-dash rejection:** `validateFactory` must reject `[factory].source` and `[factory].base_branch` values starting with `-`. All `git clone` and `git fetch` invocations in `src/backend/attach.ts`, `src/factory/checkout.ts`, `src/backend/local-worktree.ts`, and `src/backend/container.ts` must include `--` before positional repository URLs and branch/ref names, and reject any branch starting with `-`.

## Wave 2: Host File Read/Write and Symlink Containment (TJ-2160)

1. **Artifact name confinement:** `validateArtifacts`, `GlobalStore.readArtifact`, and `stageArtifacts` must accept only safe single-segment filenames matching `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` (no `/`, `\`, `..`, or NUL bytes) and verify that resolved read paths remain strictly inside `<globalDir>/artifacts` and staged write paths remain strictly inside `.ghostrail/artifacts`.
2. **Prompt path confinement:** Prompt paths (`agent.prompt`, `agent.retry_prompt`, `respond.prompt`, `triage.prompt`, `release.prompt`) must be relative paths without `..` segments or leading `/`. `HeadlessAgentRunner.readPrompt` must verify via `path.resolve` + `path.relative` (and `realpath` where applicable) that host reads stay strictly inside `promptSourceDir` and workspace reads stay strictly inside the workspace root.
3. **Workspace symlink rejection and bounded reads:** `writeWorkspaceFile` must reject absolute paths, `..` traversal, and symlink targets (refusing to follow symlinks via `[ ! -L ... ]` and atomic temp-file + `mv`, and verifying parent directories are not symlinks). `readWorkspaceFile` (in `src/agent/runner.ts` and `src/triage/engine.ts`) must reject symlinks (`[ ! -L ... ] && [ -f ... ]`), cap read bytes (`head -c 1048576`), and enforce an explicit `timeoutMs` (e.g., `10_000`).

## Wave 3: External Author Authorization on GitHub and Linear Inputs (TJ-2161)

1. **PR comment and merge authorization:** `GhHost.listComments` / `parseCommentList` must preserve `authorAssociation` from `gh pr view --json comments`. `selectNewComments` must filter comments to trusted repository associations (`OWNER`, `MEMBER`, `COLLABORATOR`, or an explicit `[respond].allowed_authors` allowlist) when `authorAssociation` is present, rejecting external `NONE`/`FIRST_TIME_CONTRIBUTOR`/`CONTRIBUTOR` comments from triggering respond passes or `resolve conflicts and merge`. `routeRespond` must run configured `[gate].commands` before `commitAndPush` when a gate is provided.
2. **Green-gate exact reviewer login matching:** Author login matching in `src/respond/green-gate.ts` must require exact case-insensitive equality (`normalized === target || base === targetBase`) with no substring `.includes()` matching. When `config.reviewers` is empty, `evaluateGreenGate` must not treat formal PR reviews from arbitrary external users as actionable findings (`recentFindings` is empty).
3. **GitHub Issues source author filtering:** `parseGitHubIssues` and `parseGitHubComments` must filter out untrusted external (`authorAssociation` not in `OWNER`, `MEMBER`, `COLLABORATOR`) issues and comments when `authorAssociation` is present in the GitHub payload. Because `gh issue list --json` does not support `authorAssociation`, `GitHubIssuesSource.listEligible` must verify each issue's `author_association` via `gh api` when absent from the list payload and fail closed (dropping the issue) on lookup failure or any untrusted association.

## Wave 4: Secret Isolation and Redaction (TJ-2162)

1. **No secrets in `docker exec` host argv and scoped container env:** `dockerExecArgs` must emit `-e KEY` (name only, without `=VALUE`), and `ContainerBackend.exec` / `stream` must pass secret values solely via `spawnCollect`'s `env` option. `DEFAULT_FORWARD_ENV` for containers must exclude `LINEAR_API_KEY`. `CommandGate.run` and workspace file helpers must not receive forwarded secrets; `HeadlessAgentRunner` receives only the active connector's `authEnvVars`; and `GitHubPublisher` / push operations receive `GH_TOKEN`/`GITHUB_TOKEN`.
2. **Complete outcome and error redaction:** All agent outcome fields (`summary`, `testPlan`, `questions`, `error`, `reason`) and caught exception messages must pass through `redactSecrets` before being emitted to `EventSink` (`events.ndjson` / `runs/*.json`), posted to tracker comments, included in GitHub PR bodies, or posted as GitHub PR comments across `src/loop/engine.ts`, `src/respond/respond.ts`, and `src/release/release.ts`. `buildRespondDeps` must pass `ctx.secrets` to `CommandGate`.

## Wave 5: HTTP and Client UI Security Controls (TJ-2163)

1. **Board UI XSS fix:** `esc()` in `src/board/page.ts` must escape single quotes (`'` to `&#39;`), matching `src/dashboard/page.ts`.
2. **Shared strict CSRF protection for Board and Dashboard:** `isCrossOriginWrite(headers)` must reject any request where `Sec-Fetch-Site` is present and not `same-origin`, reject any request where `Origin` is present and its host does not match the request `Host` header, and reject form content types (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) or mutating browser writes lacking `application/json` / same-origin headers. Both `createBoardServer` (`POST /api/control`, `POST /api/runs/:id/queue-ci-fix`) and `createDashboardServer` (`POST /api/watch`, `POST /api/queue-ci-fix`, `POST /api/merge`, `POST /api/release`) must enforce `isCrossOriginWrite`.
3. **Frame protections and CSP:** Board (`GET /`) and Dashboard (`GET /`, `GET /review`) HTML responses must include `X-Frame-Options: DENY` and `Content-Security-Policy` with `frame-ancestors 'none'`.

## Wave 6: Markers, Budgets, Fan-out, Buffers, Symlinks, and Local Permissions (TJ-2164)

1. **Green-gate marker author check:** `runGreenGateForPr` must only recognize `GREEN_GATE_READY_MARKER` and `GREEN_GATE_ESCALATED_MARKER` on comments authored by `selfLogins`.
2. **Recurrence marker author check:** `lastScheduledAt` must accept an optional `trustedAuthors` set and ignore recurrence markers from untrusted commenters when provided; `filterDue` passes the factory's bot/self logins.
3. **Linear immutable comment author ID:** `ISSUE_COMMENTS_QUERY` must query `user { id email displayName }` and `parseComments` must bind `comment.author` to immutable `user.email` (falling back to `user.id`, then `displayName` only if neither is present).
4. **Budget enforcement in `respondTick` and `triageTick`:** Both `respondTick` and `triageTick` must instantiate `createRunBudget(guardrails.maxCostUsdPerRun, guardrails.budgetUsdPerItem)`, stop starting new agent runs once `budget.exhausted()`, and charge `outcome.costUsd`. `respondTick` must also cap actionable PRs per tick using `guardrails.maxItemsPerRun`.
5. **Triage plan bounds:** `parseTriagePlan` must enforce `MAX_TRIAGE_SUB_ISSUES = 20` and deduplicate `dependsOn` indices.
6. **Subprocess output buffer cap:** `spawnCollect` must enforce a default `maxBufferBytes` cap (e.g., 16 MiB per stream) so runaway subprocesses cannot OOM-crash the host process.
7. **`skilltend` symlink conflict ordering and ancestor walk:** `planFile` must check `isSymlink && !force` before `current === null`, and `planTargets` must `lstat` every ancestor directory from the scope root down to `managedPath`.
8. **Systemd unit and `/tmp` workspace permissions:** `writeUnitFile` must create directories with `mode: 0o700` and write unit files with `mode: 0o600` (and `chmod(file, 0o600)` on overwrite). `LocalWorktreeBackend.provision` and `ContainerBackend.provision` must use `mkdtemp` (or per-user `0o700` ownership-verified directories) instead of shared unverified `/tmp/ghostrail-wt` and `/tmp/ghostrail-cc`.

## Wave 7: Doctor Docker Argv and Self-Update Integrity (TJ-2165)

1. **Doctor `docker run` secret hygiene:** `dockerEnvFlags` in `src/doctor/probes.ts` must emit `-e KEY` (name only) and supply secret values via `execOptions.env`.
2. **Self-update registry pinning and downgrade protection:** `registryLatestVersion` and `npmInstallGlobalResult` must pin `--registry=https://registry.npmjs.org/` and run with `cwd: tmpdir()` so untrusted repository `.npmrc` files cannot hijack version lookups. `cmdSelfUpdate` and `maybeSelfUpdateAndRestart` must validate semver format and refuse downgrades (`compareSemver(latest, current) <= 0`).

## Out of Scope (Human Gate)

- Modifying `.github/workflows/release.yml` (adding a GitHub Environment approval gate for OIDC npm publish) is a CI/CD workflow change and is excluded from this branch unless explicitly approved by the user.

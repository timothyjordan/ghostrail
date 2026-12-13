# Implementation Plan: Multi-agent secrets scaffolding and Antigravity CLI auth (TJ-2315)

Spec: `specs/agent-secrets-and-antigravity-auth.spec.md`
Linear issue: TJ-2315

## Task 1: Fix Antigravity connector auth env vars and probe guidance

1. Update `src/agent/connectors/antigravity.ts`:
   - Change `CAPABILITIES.authEnvVars` from `["ANTIGRAVITY_API_KEY"]` to `["GEMINI_API_KEY", "AGY_ADC_AUTH"]`.
   - Update the auth-failure `fix` message in `classifyProbeResult` to reference interactive `agy` sign-in, `GEMINI_API_KEY` (with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`), or `AGY_ADC_AUTH=true`.
2. Update `test/agent/connectors/antigravity.test.ts` to assert the updated `authEnvVars` and auth-failure `fix` guidance.
3. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 2: Scaffold all compatible agent stubs in `secrets-setup` and scope container forwarding

1. Update `src/secrets/known.ts`:
   - Expand `DEFAULT_FORWARD_ENV` to include all compatible agents' auth env vars alongside GitHub and Linear: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `MUSE_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `LINEAR_API_KEY`.
2. Update `src/secrets/setup.ts`:
   - Add single-line `DESCRIPTIONS` entries for `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AGY_ADC_AUTH`, and `MUSE_API_KEY`, and refine existing Claude descriptions to note `claude-code` and when host login vs `claude-setup` applies.
   - Update `HEADER` prose to clarify that on `local-worktree` (non-container runs), agents with a host CLI login (`agy`, `codex login`, `muse`) do not need a key in `secrets.env`. Keep every line a comment with no `KEY=` assignment syntax.
3. Update `src/secrets/load.ts`:
   - Derive `ALLOWED_REPO_ENV_KEYS` from `DEFAULT_FORWARD_ENV` plus `GHOSTRAIL_BOARD_TOKEN` and `GHOSTRAIL_SELF_LOGINS` (replacing `ANTIGRAVITY_API_KEY` with `GEMINI_API_KEY` and `AGY_ADC_AUTH`).
4. Update `src/factory/build.ts`:
   - Scope `CONTAINER_DEFAULT_FORWARD_ENV` to shared non-agent container credentials (`["GH_TOKEN", "GITHUB_TOKEN"]`).
   - Update `containerForwardEnv(agentKind, operatorForwardEnv)` so containers receive only the active connector's `authEnvVars` plus `CONTAINER_DEFAULT_FORWARD_ENV` (never `LINEAR_API_KEY` or other agents' credentials unless explicitly added in `operatorForwardEnv`).
5. Update and expand tests:
   - `test/factory/forward-env.test.ts`: verify every connector's `authEnvVars` is in `DEFAULT_FORWARD_ENV` and `ALLOWED_REPO_ENV_KEYS`, verify `CONTAINER_DEFAULT_FORWARD_ENV` excludes `LINEAR_API_KEY` and agent keys, and verify `containerForwardEnv(kind)` isolates each agent's credentials across all four kinds (`claude-code`, `codex`, `antigravity`, `muse`).
   - `test/cli/secrets-setup.test.ts`: update `REQUIRED_KEYS` to cover all compatible agents and verify existing files top up idempotently with the new agent stubs.
   - `test/secrets/load.test.ts`: verify `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `OPENAI_API_KEY`, and `MUSE_API_KEY` are accepted from `.ghostrail.env` while `ANTIGRAVITY_API_KEY` is ignored.
6. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 3: Update `doctor` agent credential checks for host CLI login and Antigravity auth

1. Update `checkAgentAuthCredential` in `src/doctor/checks.ts` to accept optional `backendKind?: BackendKind`:
   - Validate `AGY_ADC_AUTH` (`true`/`1` active, `false`/`0` disabled, blank -> `fail`, other invalid non-empty value -> `warn`).
   - Warn when `connector.kind === "antigravity"` and deprecated `ANTIGRAVITY_API_KEY` is set without `GEMINI_API_KEY` or `AGY_ADC_AUTH=true`.
   - When no auth env var is set: return `pass` (`using host \`<binary>\` login ...`) on `local-worktree`, and `warn` on `container` (containers cannot read host CLI logins unless mounted).
2. Pass `backendKind` from `runDoctor` in `src/doctor/run.ts` into `checkAgentAuthCredential`.
3. Update `test/doctor/connectors.test.ts` and add focused unit tests covering:
   - `antigravity` on `local-worktree` with no env vars (`pass`, host `agy` login)
   - `antigravity` with `GEMINI_API_KEY` (`pass`)
   - `antigravity` with `AGY_ADC_AUTH=true` (`pass`), `AGY_ADC_AUTH=false` (treated as disabled), `AGY_ADC_AUTH=maybe` (`warn`), blank (`fail`)
   - `antigravity` with deprecated `ANTIGRAVITY_API_KEY` (`warn`)
   - `antigravity` / `codex` / `muse` on `container` with no env vars (`warn`)
   - `agentProbeInvocation` forwarding `GEMINI_API_KEY` and `AGY_ADC_AUTH` for `antigravity`.
4. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 4: Update docs and existing specs, run full verification, and open PR

1. Update `docs/setup.md`, `docs/config.md`, `docs/factory-research.md`, `specs/secrets-setup.spec.md`, and `specs/headless-agent-connectors.spec.md` to match the updated credential list, Antigravity auth behavior, `local-worktree` host login + `systemd --user` notes, and per-connector container forwarding.
2. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:e2e` and confirm all checks are green.
3. Commit atomically, push `feat/agent-secrets-and-antigravity-auth`, open a PR referencing `TJ-2315`, move `TJ-2315` to `In Review`, and monitor CI and roborev until green.

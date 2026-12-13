# Spec: Multi-agent secrets scaffolding and Antigravity CLI auth (TJ-2315)

Source of intent: TJ-2315. Written before the implementation. Defines the black-box contract for scaffolding credentials across all compatible agents, keeping container forwarding least-privilege, and aligning the Antigravity connector and `doctor` checks with how `agy` authenticates.

## Problem

1. `ghostrail install` and `ghostrail secrets-setup` scaffold `~/.config/ghostrail/secrets.env` from `DEFAULT_FORWARD_ENV` (`src/secrets/known.ts`), which still lists only Claude Code (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`), GitHub (`GH_TOKEN`, `GITHUB_TOKEN`), and Linear (`LINEAR_API_KEY`). Users configuring `codex`, `antigravity`, or `muse` see no stubs for their agent and no guidance on whether host CLI login works without an API key.
2. `containerForwardEnv` currently merges `CONTAINER_DEFAULT_FORWARD_ENV` (which carries Claude Code keys) with the active connector's `authEnvVars`, so adding other agents to `DEFAULT_FORWARD_ENV` without scoping container forwarding would leak unrelated agents' keys into every container.
3. `antigravityConnector` (`src/agent/connectors/antigravity.ts`) declares `authEnvVars: ["ANTIGRAVITY_API_KEY"]`, and `ALLOWED_REPO_ENV_KEYS` and docs repeat it. The Antigravity CLI (`agy`) does not read `ANTIGRAVITY_API_KEY`. It uses:
   - The user's cached local Google Account or Google Cloud SSO login (OS keyring or interactive `agy` session) by default, which needs no environment variable on `local-worktree`.
   - `GEMINI_API_KEY` when `"modelProvider": "gemini"` is set in `~/.gemini/antigravity-cli/settings.json`.
   - `AGY_ADC_AUTH=true` for Google Cloud Application Default Credentials (`gcloud auth application-default login`).
4. On `local-worktree`, `ghostrail doctor` emits a warning whenever a non-Claude connector has no auth env var set, even when the user intentionally authenticates via host CLI login and the live probe succeeds.

## Contracts

### 1. Known credentials and `secrets-setup` scaffolding

- `DEFAULT_FORWARD_ENV` (`src/secrets/known.ts`, re-exported from `src/secrets/index.ts` and `src/factory/build.ts`) is the canonical ordered list of credentials Ghostrail knows about and `secrets-setup` scaffolds:
  1. `ANTHROPIC_API_KEY`
  2. `CLAUDE_CODE_OAUTH_TOKEN`
  3. `OPENAI_API_KEY`
  4. `GEMINI_API_KEY`
  5. `AGY_ADC_AUTH`
  6. `MUSE_API_KEY`
  7. `GH_TOKEN`
  8. `GITHUB_TOKEN`
  9. `LINEAR_API_KEY`
- **Connector parity invariant:** Every env var listed in `connector.capabilities.authEnvVars` for every connector in `AGENT_CONNECTORS` must appear in `DEFAULT_FORWARD_ENV`, in `KNOWN_SECRETS`, and in `ALLOWED_REPO_ENV_KEYS`. Adding a connector with a new auth env var without updating these lists must fail tests.
- **`KNOWN_SECRETS` (`src/secrets/setup.ts`):**
  - Preserves exact 1-to-1 ordered parity with `DEFAULT_FORWARD_ENV` via `Record<CredentialKey, string>`.
  - Every description is single-line (no `\n` or `\r`), non-empty, names which agent or service uses it, and states when host CLI login works without setting it.
  - `renderFile` header explains that on `local-worktree` (non-container runs), agents signed in on the host (`agy`, `codex login`, `muse`, or `claude` without a `claude-setup` profile) do not require an API key in `secrets.env`; secrets are needed for API-key billing, `claude-setup` profiles, containers, or headless machines without keyring access.
  - Every non-blank line emitted by `renderFile` and `appendPlaceholders` remains a comment (zero live variables parsed by `parseEnvFile`), and header prose never triggers `mentionedKeys`.
  - Existing `secrets.env` files are topped up idempotently on `ghostrail secrets-setup --write`: only missing keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `MUSE_API_KEY`) are appended; existing lines and values remain untouched.

### 2. Repo-local `.ghostrail.env` allowlist (`src/secrets/load.ts`)

- `ALLOWED_REPO_ENV_KEYS` includes every key in `DEFAULT_FORWARD_ENV` plus `"GHOSTRAIL_BOARD_TOKEN"` and `"GHOSTRAIL_SELF_LOGINS"`.
- `"ANTIGRAVITY_API_KEY"` is removed from `ALLOWED_REPO_ENV_KEYS`.

### 3. Least-privilege container forwarding (`src/factory/build.ts`)

- `CONTAINER_DEFAULT_FORWARD_ENV` holds only the shared non-agent credentials forwarded into containers by default: `["GH_TOKEN", "GITHUB_TOKEN"]` (never `LINEAR_API_KEY`, and never unrelated agent credentials).
- `containerForwardEnv(agentKind, operatorForwardEnv)` returns:
  - The active connector's `capabilities.authEnvVars` (when `agentKind` resolves to a connector)
  - Plus `CONTAINER_DEFAULT_FORWARD_ENV` (`GH_TOKEN`, `GITHUB_TOKEN`)
  - Excluding `LINEAR_API_KEY` from the default set
  - Plus any explicit `operatorForwardEnv` (`[backend].forward_env`), deduplicated in insertion order.
- Consequences verified by tests:
  - `containerForwardEnv("claude-code")` includes `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, and excludes `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `MUSE_API_KEY`, `LINEAR_API_KEY`.
  - `containerForwardEnv("codex")` includes `OPENAI_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, and excludes Anthropic, Gemini/Antigravity, Muse, and Linear keys.
  - `containerForwardEnv("antigravity")` includes `GEMINI_API_KEY`, `AGY_ADC_AUTH`, `GH_TOKEN`, `GITHUB_TOKEN`, and excludes Anthropic, OpenAI, Muse, and Linear keys.
  - `containerForwardEnv("muse")` includes `MUSE_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, and excludes Anthropic, OpenAI, Gemini/Antigravity, and Linear keys.
  - Explicit `operatorForwardEnv` entries (including `LINEAR_API_KEY` or custom vars) are still appended when configured by the operator.

### 4. Antigravity connector auth (`src/agent/connectors/antigravity.ts`)

- `antigravityConnector.capabilities.authEnvVars` is `["GEMINI_API_KEY", "AGY_ADC_AUTH"]`.
- `classifyProbeResult` auth-failure `fix` guidance directs users to:
  `sign in with \`agy\`, or set GEMINI_API_KEY (with "modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json) or AGY_ADC_AUTH=true`.

### 5. `ghostrail doctor` agent credential checks (`src/doctor/checks.ts`, `src/doctor/run.ts`)

`checkAgentAuthCredential(connector, env, backendKind?)` for non-Claude connectors:

1. **Blank env var:** If any key in `connector.capabilities.authEnvVars` is present in `env` with only whitespace (`classifyCredential(env[key]) === "blank"`), return `fail` (`<KEY> is set but empty`).
2. **Active env var:**
   - For `AGY_ADC_AUTH`, treat only `"true"` or `"1"` (case-insensitive, trimmed) as active. On `local-worktree`, return `pass` (`using AGY_ADC_AUTH`). On `container`, return `warn` noting that `AGY_ADC_AUTH` also requires Google Cloud ADC credentials mounted into the container (for example via `[backend].mounts`). If set to `"false"` or `"0"`, treat it as disabled (not active). If set to any other non-empty value, return `warn` noting `AGY_ADC_AUTH` expects `true`.
   - For all other auth env vars, any non-empty value counts as active and returns `pass` (`using <KEY>`, noting the container `settings.json` requirement for `antigravity` + `GEMINI_API_KEY` on `container`).
3. **Deprecated `ANTIGRAVITY_API_KEY`:** For `connector.kind === "antigravity"`, when no active auth env var is set and `classifyCredential(env.ANTIGRAVITY_API_KEY) === "set"`, return `warn` explaining that `ANTIGRAVITY_API_KEY` is ignored by `agy` and advising to remove it and sign in with `agy` (subscription), or configure `GEMINI_API_KEY` / `AGY_ADC_AUTH=true`.
4. **No auth env var set:**
   - When `backendKind === "container"`: return `warn` explaining that no `<vars>` env var is set and container runs cannot access host CLI logins unless mounted, with an actionable `fix`.
   - Otherwise (`local-worktree` or omitted): return `pass` noting that Ghostrail will use the host `<binary>` login (`using host \`<binary>\` login (no <vars> env var set)`), letting the live auth probe verify whether the login works.
5. `runDoctor` passes `backendKind` to `checkAgentAuthCredential(activeConnector, options.env, backendKind)`.

### 6. Documentation updates

Update `docs/setup.md`, `docs/config.md`, `docs/factory-research.md`, `specs/secrets-setup.spec.md`, and `specs/headless-agent-connectors.spec.md` to:
- Document the full set of scaffolded agent credentials and `GEMINI_API_KEY` / `AGY_ADC_AUTH` for `antigravity`.
- Document that `local-worktree` runs (including `systemd --user` daemons) run as the operator's own user and inherit host CLI logins for `antigravity`, `codex`, and `muse` without requiring an API key in `secrets.env` (noting the Linux headless/locked keyring caveat and the `claude-setup` profile redirect exception).
- Document per-connector container env forwarding.

## Non-goals

- Implementing `launchd` service installation on macOS.
- Adding `agy`, `codex`, or `muse` binaries to `docker/factory.Dockerfile`.
- Changing `claude-code` profile redirection or `checkClaudeAuthCredential` behavior.

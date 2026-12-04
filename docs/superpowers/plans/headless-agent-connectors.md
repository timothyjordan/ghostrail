# Implementation Plan: Headless Agent Connectors and Worktree-First Isolation

**Spec:** `specs/headless-agent-connectors.spec.md`
**Linear:** `TJ-2114`
**Goal:** Replace the hardcoded Claude Code agent wiring with a pluggable headless agent connector architecture supporting `claude-code`, `antigravity`, `muse`, and `codex`, running worktree-first with no redundant container wrapper for self-sandboxed agents.

## Architecture overview

- `src/agent/connector.ts`: Defines `AgentConnector`, `AgentCapabilities`, `ConnectorInvocationOptions`, `AgentInvocation`, `ConnectorOutput`, and `AuthProbeResult`.
- `src/agent/runner.ts`: Implements `HeadlessAgentRunner` (`Agent`) shared by all connectors, handling prompt loading, rendering, backend execution, `.ghostrail/result.json` reading, spend tracking, timeouts, and silent-run recovery.
- `src/agent/connectors/`: Four focused, pure connector modules (`claude-code.ts`, `codex.ts`, `antigravity.ts`, `muse.ts`).
- `src/agent/registry.ts`: Maps `AgentKind` to its `AgentConnector` and exposes `createAgent`.
- `src/backend/proc.ts` & `src/backend/types.ts`: Adds optional `stdin?: string` support to `ExecOptions` and `spawnCollect`.
- `src/backend/policy.ts`: Encodes the worktree-first default and redundant-container warning advisory.
- `src/config/schema.ts` & `src/config/load.ts`: Validates `AGENT_KINDS`, adds optional `model`, `binary`, and `extra_args` to `[agent]`, and defaults `[backend].kind` to `"local-worktree"`.

## Tasks

### Task 1: Add optional `stdin` support to `Backend.exec`

**Files:**
- Modify: `src/backend/types.ts`
- Modify: `src/backend/proc.ts`
- Modify: `src/backend/container.ts` (pipe `stdin` into `docker exec -i` when `options.stdin !== undefined`)
- Test: `tests/backend/proc.test.ts`

**Steps:**
1. Add `stdin?: string` to `ExecOptions` in `src/backend/types.ts`.
2. Update `spawnCollect` in `src/backend/proc.ts` so when `options.stdin !== undefined`, stdio uses `["pipe", "pipe", "pipe"]`, writes `options.stdin` as UTF-8, and ends stdin cleanly (ignoring `EPIPE` if the child exits early).
3. Update `ContainerBackend.exec` / `stream` to pass `-i` to `docker exec` when `options.stdin !== undefined`.
4. Add unit tests verifying `stdin` delivery, empty string stdin, and early-exit `EPIPE` safety.

### Task 2: Extend `[agent]` config schema and validation

**Files:**
- Modify: `src/config/schema.ts`
- Modify: `src/config/load.ts`
- Test: `tests/config/load.test.ts`

**Steps:**
1. Export `AGENT_KINDS = ["claude-code", "antigravity", "muse", "codex"] as const` and `AgentKind`.
2. Add optional `model?: string`, `binary?: string`, and `extraArgs?: string[]` to `AgentConfig`.
3. Validate `agent.kind` against `AGENT_KINDS`, validate `binary` (non-empty, no NUL bytes), and validate `extra_args` (array of strings) in `src/config/load.ts`.
4. Ensure omitting `[backend]` defaults `backend.kind` to `"local-worktree"` with `managedCheckout: true`.
5. Add unit tests covering valid configs for all four agent kinds, unknown kind error formatting, `binary`/`extra_args` validation, and omitted `[backend]` defaults.

### Task 3: Define connector contract and shared `HeadlessAgentRunner`

**Files:**
- Create: `src/agent/connector.ts`
- Create: `src/agent/runner.ts`
- Test: `tests/agent/runner.test.ts`

**Steps:**
1. Create `src/agent/connector.ts` with all public interfaces from the spec.
2. Create `src/agent/runner.ts` implementing `HeadlessAgentRunner`:
   - Reads prompt from workspace or `promptSourceDir`.
   - Renders prompt via `renderPrompt` (with hook for the unattended precedence preamble from `TJ-2116`) and stages it to `.ghostrail/prompt.md` for file-based connectors (such as `muse`).
   - Calls `connector.buildInvocation(...)` and executes through `backend.exec`.
   - Extracts spend once via `connector.parseOutput(...)` and attaches it to every outcome.
   - Reads `.ghostrail/result.json`, handles timeouts (`transient: true`), non-zero exits, and silent noops.
3. Write unit tests using a fake `Backend` and fake `AgentConnector` verifying every branch: `done`, `blocked`, `failed`, `noop` with reason, `noop` without reason (recovered from `spokenReason`), timeout with spend, signal death (`transient: true`), missing prompt, and greenroom `promptSourceDir`.

### Task 4: Implement the `claude-code` connector (preserving existing behavior)

**Files:**
- Create: `src/agent/connectors/claude-code.ts`
- Modify: `src/agent/claude-code.ts` (delegate `ClaudeCodeAgent` to `HeadlessAgentRunner` + `claudeCodeConnector`, keep `buildClaudeArgs` and `RESULT_PATH` exported)
- Test: `tests/agent/connectors/claude-code.test.ts`

**Steps:**
1. Wrap `buildClaudeArgs`, `costFromJson`, `spokenReason`, `describeAgentFailure`, and the existing `claude -p` probe classification into `claudeCodeConnector`.
2. Support `agent.binary` (default `"claude"`), `agent.model`, and `agent.extraArgs`.
3. Verify all existing Claude Code unit tests pass unchanged, plus new tests for `binary`, `model`, `extraArgs`, and `classifyProbeResult`.

### Task 5: Implement `codex`, `antigravity`, and `muse` connectors

**Files:**
- Create: `src/agent/connectors/codex.ts`
- Create: `src/agent/connectors/antigravity.ts`
- Create: `src/agent/connectors/muse.ts`
- Test: `tests/agent/connectors/codex.test.ts`
- Test: `tests/agent/connectors/antigravity.test.ts`
- Test: `tests/agent/connectors/muse.test.ts`

**Steps:**
1. Implement `codexConnector`: `buildInvocation` (`codex exec - --json --sandbox workspace-write --trust --ephemeral`, `--model`, `extraArgs`, prompt on stdin; never `--full-auto`), JSONL `parseOutput` (`item.completed` / `agent_message`, `turn.completed` usage, `turn.failed`, `error`), and read-only `buildProbeInvocation` / `classifyProbeResult`.
2. Implement `antigravityConnector`: default binary `"agy"`, `buildInvocation` (`agy -p <prompt> --output-format json --sandbox --dangerously-skip-permissions`, optional `--model`, `--print-timeout`, `extraArgs`), JSON envelope `parseOutput` (`status`, `response`, `error`, `usage`), and `buildProbeInvocation` / `classifyProbeResult`.
3. Implement `museConnector`: default binary `"muse"`, `buildInvocation` (`muse exec --json --prompt-file .ghostrail/prompt.md --trust-workspace --no-session-log`, unattended approval/sandbox flags, optional `--model`, `extraArgs`), JSONL `parseOutput`, and `buildProbeInvocation` / `classifyProbeResult`.
4. Add black-box unit tests for each connector covering deterministic argv construction (including `--trust` / `--trust-workspace`, `--sandbox`, and absence of deprecated `--full-auto`), `binary` and `extraArgs` overrides, stdout/stderr parsing (`spokenReason`, usage/cost, error summary), and auth probe classification (`pass`, `warn`, `fail`).

### Task 6: Add connector registry, worktree-first policy, and CLI/doctor wiring

**Files:**
- Create: `src/agent/registry.ts`
- Create: `src/backend/policy.ts`
- Modify: `src/agent/index.ts`
- Modify: `src/cli/commands.ts` (use `createAgent(config.agent, ...)` in `cmdRun`, `cmdWatch`, `cmdRespond`, `cmdTriage`, `cmdRelease`)
- Modify: `src/doctor/checks.ts`, `src/doctor/probes.ts`, `src/doctor/run.ts` (delegate agent credential check and auth probe to the active connector; surface `checkIsolationPolicy` warning when a self-sandboxed agent is wrapped in `container`)
- Test: `tests/agent/registry.test.ts`
- Test: `tests/backend/policy.test.ts`

**Steps:**
1. Implement `getAgentConnector`, `listAgentConnectors`, and `createAgent` in `src/agent/registry.ts`.
2. Implement `resolveDefaultBackendKind` and `checkIsolationPolicy` in `src/backend/policy.ts`.
3. Wire `createAgent` into all CLI command builders so every loop honors `[agent].kind`.
4. Update `doctor` to use `connector.capabilities.authEnvVars`, `connector.buildProbeInvocation`, and `connector.classifyProbeResult`, and emit an isolation advisory warning when `backend.kind === "container"` with a `selfSandboxed` connector.
5. Add unit tests for registry dispatch, isolation policy advisories, and doctor multi-connector probing.

## Verification

Run all local checks before committing each task and before opening a PR:

```bash
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:e2e
pnpm build
```

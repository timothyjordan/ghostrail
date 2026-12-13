# Spec: Headless Agent Connectors and Worktree-First Isolation

Source of intent: TJ-2114. Written before the implementation.

## Problem

Today `src/agent/` only implements `ClaudeCodeAgent` (`claude-code`), and `[agent].kind` in `ghostrail.toml` is an unvalidated string whose CLI wiring defaults to Claude Code. Operators who already use Antigravity, Muse, or Codex cannot point Ghostrail at their preferred coding agent without writing a custom wrapper.

At the same time, Ghostrail's original Phase 0 defaults treated a Docker container (`container-per-run`) as the default safety boundary. Modern headless coding agents (Claude Code, Antigravity, Muse, and Codex) already ship their own execution sandboxes and tool-permission controls. Wrapping a self-sandboxed agent in an extra Docker container or VM adds image-build friction, breaks host CLI logins, and creates nested-sandbox failures without adding meaningful protection for a developer running Ghostrail on their own machine.

What every factory run still requires is filesystem and git isolation: a clean, separate git worktree on its own branch so concurrent or unattended runs never touch the operator's active checkout or dirty working tree.

## Goals

1. Define a clean, pluggable headless agent connector contract in `src/agent/` so adding or updating an agent does not require changes to `src/loop/`, `src/respond/`, `src/triage/`, or `src/publish/`.
2. Ship four first-class MVP connectors: `claude-code` (existing), `antigravity`, `muse`, and `codex`.
3. Enforce worktree-first isolation: every run executes in a clean separate git worktree per run (from a managed clone or local checkout), and Ghostrail does not wrap self-sandboxed agents in an extra Docker or VM container by default.

## Public surface

### Config schema (`src/config/schema.ts`, `src/config/load.ts`)

```ts
export const AGENT_KINDS = ["claude-code", "antigravity", "muse", "codex"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export interface AgentConfig {
  /** Which headless coding agent connector to invoke. */
  kind: AgentKind;
  /** Path to the prompt file, relative to the config file. */
  prompt: string;
  /** Tool allowlist forwarded to connectors that support it. */
  allowedTools: string[];
  /** Optional model identifier forwarded to connectors that support it. */
  model?: string;
  /** Optional override for the agent CLI binary name or absolute path. */
  binary?: string;
  /** Optional extra CLI flags appended verbatim after connector-managed flags. */
  extraArgs?: string[];
}
```

In `ghostrail.toml`:

```toml
[agent]
kind = "codex"                # claude-code | antigravity | muse | codex
prompt = "prompts/resolve-issue.md"
allowed_tools = ["Read", "Edit", "Write", "Bash", "Grep", "Glob"]
model = "o3"                  # optional
binary = "/usr/local/bin/codex" # optional
extra_args = []               # optional
```

### Connector contract (`src/agent/connector.ts`)

```ts
export interface AgentCapabilities {
  /** True when the agent CLI manages its own sandbox and does not need a container wrapper. */
  readonly selfSandboxed: boolean;
  /** True when the CLI accepts a per-run USD budget cap flag. */
  readonly supportsBudgetUsd: boolean;
  /** True when the CLI accepts an explicit tool allowlist flag. */
  readonly supportsAllowedTools: boolean;
  /** True when the CLI accepts a model override flag. */
  readonly supportsModel: boolean;
  /** Default executable name resolved on PATH when `agent.binary` is unset. */
  readonly defaultBinary: string;
  /** Environment variable names checked by `doctor` for credential presence. */
  readonly authEnvVars: readonly string[];
}

export interface ConnectorInvocationOptions {
  /** Fully rendered prompt text (including unattended-factory preamble). */
  prompt: string;
  /** Workspace-relative path where the rendered prompt is staged (".ghostrail/prompt.md"). */
  promptFilePath: string;
  /** Workspace-relative directory to grant access to (always "."). */
  workspaceDir: string;
  /** Agent config section from `ghostrail.toml`. */
  agent: AgentConfig;
  /** Guardrails for budget and timeout. */
  guardrails: Guardrails;
  /** Optional backend-space profile dir (used by `claude-code` when present). */
  profileDir?: string;
}

export interface AgentInvocation {
  /** Full argv array, starting with the binary. Spawned directly, never via a shell. */
  command: string[];
  /** Optional extra environment variables for the child process. */
  env?: Record<string, string>;
  /** Optional prompt or payload written to the child process stdin. */
  stdin?: string;
}

export interface ConnectorOutput {
  /** Reported spend in USD, if emitted by the CLI. Undefined when unknown. */
  costUsd?: number;
  /** Short human-readable summary recovered from stdout/stderr for silent noops. */
  spokenReason?: string;
  /** Normalized failure message when the process exits non-zero without a result file. */
  failureSummary?: string;
}

export interface AuthProbeResult {
  status: "pass" | "warn" | "fail";
  detail: string;
  fix?: string;
}

export interface AgentConnector {
  readonly kind: AgentKind;
  readonly capabilities: AgentCapabilities;
  /** Build deterministic argv, env, and optional stdin for one headless run. Pure. */
  buildInvocation(options: ConnectorInvocationOptions): AgentInvocation;
  /** Parse connector-specific stdout/stderr for spend, silent reason, and failures. Pure. */
  parseOutput(result: ExecResult): ConnectorOutput;
  /** Build a minimal read-only probe command for `ghostrail doctor`. Pure. */
  buildProbeInvocation(agent: AgentConfig, profileDir?: string): AgentInvocation;
  /** Interpret the probe's ExecResult into a doctor check outcome. Pure. */
  classifyProbeResult(result: ExecResult): AuthProbeResult;
}
```

### Shared runner and registry (`src/agent/runner.ts`, `src/agent/registry.ts`)

```ts
export interface CreateAgentOptions {
  /** Host path to a composed Claude profile (used only by `claude-code`). */
  profileDir?: string;
  /** Host directory to read prompt files from (greenroom configs). */
  promptSourceDir?: string;
}

export class HeadlessAgentRunner implements Agent {
  constructor(
    connector: AgentConnector,
    options?: CreateAgentOptions,
  );
  run(context: AgentContext): Promise<AgentOutcome>;
}

export function getAgentConnector(kind: string): AgentConnector | undefined;
export function listAgentConnectors(): readonly AgentConnector[];
export function createAgent(config: AgentConfig, options?: CreateAgentOptions): Agent;
```

### Backend ExecOptions addition (`src/backend/types.ts`)

```ts
export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Optional text written to the child process stdin before closing stdin. */
  stdin?: string;
}
```

### Worktree-first isolation policy (`src/backend/policy.ts`)

```ts
export interface IsolationAdvisory {
  level: "ok" | "warn";
  detail: string;
  fix?: string;
}

export function resolveDefaultBackendKind(connector: AgentConnector): BackendKind;
export function checkIsolationPolicy(
  backend: BackendConfig,
  connector: AgentConnector,
): IsolationAdvisory;
```

## Behavior

### Shared runner lifecycle (`HeadlessAgentRunner`)

Every connector runs through the same lifecycle so outcomes, guardrails, and failure modes behave identically regardless of which agent is configured:

1. **Read prompt template.** Read `agent.prompt` from `promptSourceDir` (when set, for greenroom configs) or from the provisioned workspace through `backend.exec`. If missing, return `{ status: "failed", error: "could not read prompt file: <path>" }` without invoking the agent.
2. **Render and stage prompt.** Substitute `WorkItem` fields via `renderPrompt(template, item)` and prepend the unattended-factory precedence preamble (defined in `specs/handheld-setup-and-green-gate.spec.md`) so the agent knows it is running unattended and must write `.ghostrail/result.json`. Stage the rendered prompt to `.ghostrail/prompt.md` inside the workspace (excluded from git commits alongside `.ghostrail/result.json`) for connectors that read from a file.
3. **Build invocation.** Call `connector.buildInvocation(...)` with `prompt`, `promptFilePath: ".ghostrail/prompt.md"`, `workspaceDir: "."`, `agent`, `guardrails`, and `profileDir: workspace.profilePath ?? options.profileDir`.
4. **Execute in worktree.** Call `backend.exec(workspace, invocation.command, { timeoutMs: guardrails.timeoutMs, env: invocation.env, stdin: invocation.stdin })`. Commands are always spawned directly as an argv array, never interpolated into a shell string.
5. **Extract spend.** Call `connector.parseOutput(run)` once before returning, and attach `costUsd` (when present) to every outcome (`done`, `blocked`, `failed`, `noop`) so timeouts and failed runs still count against `max_cost_usd_per_run`.
6. **Handle timeout.** If `run.timedOut` is true, return `{ ...spend, status: "failed", error: "agent timed out", transient: true }`.
7. **Read `.ghostrail/result.json`.** If the file exists and is non-empty, parse it with `parseAgentResult(raw)`. If the outcome is `noop` with no `reason`, recover `parsed.spokenReason` when available. Return `{ ...spend, ...outcome }`.
8. **Handle non-zero exit without result.** If `run.exitCode !== 0`, return `{ ...spend, status: "failed", error: parsed.failureSummary ?? describeAgentFailure(...), ...(run.signal ? { transient: true } : {}) }`.
9. **Handle clean exit without result.** Return `{ ...spend, status: "noop", reason: parsed.spokenReason ?? describeSilentRun(run.stdout, run.stderr) }`.

### MVP connectors

All four connectors share `.ghostrail/result.json` as the completion contract and never perform git commits, pushes, or PR creation themselves (except the dedicated `release` pass).

1. **`claude-code` (`src/agent/connectors/claude-code.ts`)**
   - `capabilities`: `selfSandboxed: true`, `supportsBudgetUsd: true`, `supportsAllowedTools: true`, `supportsModel: true`, `defaultBinary: "claude"`, `authEnvVars: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]`.
   - `buildInvocation`: preserves existing `buildClaudeArgs` behavior verbatim (`-p <prompt> --output-format json --permission-mode acceptEdits --add-dir .`, plus `--settings`, `--allowedTools`, `--max-budget-usd`, `--model`, and `extraArgs`). Sets `HOME` and `CLAUDE_CONFIG_DIR` when `profileDir` is provided.
   - `parseOutput`: reuses existing `costFromJson`, `spokenReason`, and `describeAgentFailure`.
   - `buildProbeInvocation` / `classifyProbeResult`: preserves existing `claude -p` auth probe behavior, including `401 Invalid bearer token` detection.

2. **`codex` (`src/agent/connectors/codex.ts`, official docs: `https://learn.chatgpt.com/docs/non-interactive-mode`)**
   - `capabilities`: `selfSandboxed: true`, `supportsBudgetUsd: false`, `supportsAllowedTools: false`, `supportsModel: true`, `defaultBinary: "codex"`, `authEnvVars: ["OPENAI_API_KEY"]`.
   - `buildInvocation`: invokes `<binary> exec - --json --sandbox workspace-write --trust --ephemeral` (plus `--model <model>` when configured, plus `extraArgs`), delivering the rendered prompt via `stdin` (bound by the `-` positional argument). `--trust` is required so project `AGENTS.md` loads inside a fresh worktree; `--ephemeral` avoids polluting interactive session history. Note: `--full-auto` is deprecated/unsupported and must NOT be passed.
   - `parseOutput`: parses Codex JSONL events on `stdout` (`thread.started`, `turn.started`, `item.completed` where `item.type === "agent_message"` for `spokenReason`, `turn.completed` with `usage: { input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens }`, `turn.failed`, and `error`).
   - `buildProbeInvocation`: runs a minimal read-only `codex exec - --json --sandbox read-only --ephemeral` check (or `--version` when `--quick` is used) and classifies `401` / invalid API key / missing login distinctly.

3. **`antigravity` (`src/agent/connectors/antigravity.ts`, official docs: `https://antigravity.google/docs/cli/headless/`)**
   - `capabilities`: `selfSandboxed: true`, `supportsBudgetUsd: false`, `supportsAllowedTools: false`, `supportsModel: true`, `defaultBinary: "agy"`, `authEnvVars: ["GEMINI_API_KEY", "AGY_ADC_AUTH"]`.
   - `buildInvocation`: invokes `<binary> -p <prompt> --output-format json --sandbox --dangerously-skip-permissions` (or scoped `permissions.allow` / `--mode auto` when configured, plus `--model <slug>`, optional `--print-timeout <dur>` derived from `guardrails.timeoutMs`, and `extraArgs` such as `--effort <level>`). `--sandbox` enables Antigravity's built-in terminal sandbox.
   - `parseOutput`: parses the clean JSON envelope on `stdout` (`conversation_id`, `status`: `"SUCCESS" | "ERROR" | "CANCELED" | "INTERRUPTED" | "INVALID" | "WAITING" | "RUNNING"`, `response` for `spokenReason`, `error` for `failureSummary`, `duration_seconds`, `num_turns`, and `usage`: `{ input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens }`). Diagnostics on `stderr` are kept separate and used only as fallback context on failure.
   - `buildProbeInvocation`: runs a minimal read-only `agy -p "ok" --output-format json --sandbox` check and classifies `status === "SUCCESS"` as `pass`, auth/credential errors as `fail`, and missing binary distinctly.

4. **`muse` (`src/agent/connectors/muse.ts`, official docs: `https://dev.meta.ai/docs/muse-code/configuration`)**
   - `capabilities`: `selfSandboxed: true`, `supportsBudgetUsd: false`, `supportsAllowedTools: false`, `supportsModel: true`, `defaultBinary: "muse"`, `authEnvVars: ["MUSE_API_KEY"]`.
   - `buildInvocation`: invokes `<binary> exec --json --prompt-file .ghostrail/prompt.md --trust-workspace --no-session-log` with unattended approval/sandbox flags (e.g. `--approval-mode` / `--yolo` / `--sandbox-network` as appropriate for unattended runs, plus `--model <id>` when configured, and `extraArgs` such as `--reasoning-effort <level>` or `--max-model-steps <n>`). `--trust-workspace` is required so project `AGENTS.md` loads in a fresh worktree.
   - `parseOutput`: parses Muse Code JSONL events on `stdout` to extract the final assistant response (`spokenReason`), usage/token metadata when emitted, and error events when exiting non-zero.
   - `buildProbeInvocation`: runs a minimal read-only `muse exec --json --no-session-log` auth check and classifies auth failures vs missing binary vs network errors.

All connector-specific CLI flags remain isolated inside each connector's `buildInvocation` and `parseOutput` functions, and operators can override `binary` or append `extra_args` in `ghostrail.toml` without waiting for a Ghostrail release.

### Config validation and error handling

- `[agent].kind` must be one of `AGENT_KINDS`. Any unknown kind fails config loading with a clear error listing the supported connectors: `config error at agent.kind: expected one of claude-code, antigravity, muse, codex`.
- `[agent].binary`, when set, must be a non-empty string with no NUL bytes.
- `[agent].extra_args`, when set, must be an array of strings.
- If a connector sets `supportsBudgetUsd: false` and `guardrails.budget_usd_per_item` is a finite number, Ghostrail logs a single warning at run start noting that budget caps are enforced via wall-clock `timeout` and post-run `max_cost_usd_per_run` (when spend is reported), rather than a hard in-flight CLI flag.

### Worktree-first isolation policy

1. **Always a clean worktree per run.** Every run provisions a fresh git worktree via `LocalWorktreeBackend` (or a fresh clone when `[factory].source` is set) on its own branch (`<branch_prefix>/<id>-<slug>`). Ghostrail never runs an agent directly inside the operator's working checkout.
2. **Managed checkout by default.** `[backend].managed_checkout` continues to default to `true`, so worktrees are created from Ghostrail's managed clone under `<stateHome>/repos/<key>` rather than sharing the operator's local git object store. Operators can set `managed_checkout = false` to create worktrees directly from their local checkout to save disk space.
3. **No redundant container wrapper for self-sandboxed agents.**
   - `resolveDefaultBackendKind(connector)` returns `"local-worktree"` for every connector where `capabilities.selfSandboxed === true`.
   - When `[backend]` is omitted from `ghostrail.toml`, config loading defaults `[backend].kind` to `"local-worktree"`.
   - When an operator explicitly configures `[backend].kind = "container"` with a `selfSandboxed` connector, Ghostrail honors the explicit choice (for example, in multi-tenant or untrusted CI environments), and `checkIsolationPolicy` returns `{ level: "warn", detail: "<kind> already provides its own sandbox; wrapping it in a Docker container adds overhead and may break host CLI auth", fix: "set [backend] kind = \"local-worktree\"" }`.
4. **Idempotent cleanup.** `LocalWorktreeBackend.teardown` always removes the worktree directory and runs `git worktree prune`, even when the agent times out, crashes, or is killed by a signal.

## Unaffected

- `ClaudeCodeAgent` remains exported from `src/agent/index.ts` as a thin wrapper or alias over `HeadlessAgentRunner` + `claudeCodeConnector` so existing imports and tests keep working.
- `ContainerBackend` (`src/backend/container.ts`) is not deleted; it remains available for explicit opt-in.
- `.ghostrail/result.json` (`src/agent/result.ts`) and prompt template placeholders (`src/agent/prompt.ts`) do not change format.
- Loop engine (`src/loop/engine.ts`), respond pass (`src/respond/respond.ts`), triage (`src/triage/`), and publish (`src/publish/`) continue to depend only on the `Agent` port in `src/loop/ports.ts`.

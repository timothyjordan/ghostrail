/**
 * The typed ghostrail configuration, normalized from `ghostrail.toml`.
 *
 * The TOML uses snake_case keys (`base_branch`, `allowed_tools`, ...); parsing
 * normalizes them to the camelCase fields below. Only the Phase 0 surface is
 * modeled here; `[store]` and `[board]` arrive in later phases.
 */

export const SOURCE_KINDS = ["linear", "github-issues", "beads"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const BACKEND_KINDS = [
  "local-worktree",
  "container",
  "firecracker",
  "e2b",
  "remote",
] as const;
export type BackendKind = (typeof BACKEND_KINDS)[number];

export interface FactoryConfig {
  name: string;
  baseBranch: string;
  /**
   * Optional clone source (a git URL or path). When set, each run clones it
   * fresh and tears it down, needing no persisted local checkout. When unset,
   * the factory operates on the local `--repo`.
   */
  source?: string;
}

/**
 * Who an eligible item must be assigned to. `"unassigned"` matches items with no
 * assignee; `"me"` matches the acting user (the factory's bot identity); any
 * other string matches a specific user by email (contains `@`) or id. Omitted
 * means assignee is not filtered.
 */
export type AssigneeFilter = string;

export interface EligibleFilter {
  state?: string;
  /** One or more labels an item must carry to be eligible (cumulative AND). */
  labels: string[];
  /** Optional labels that disqualify an item if it carries any of them (case-insensitive). */
  excludeLabels?: string[];
  /** Optional assignee constraint: `"unassigned"` | `"me"` | a user email or id. */
  assignee?: AssigneeFilter;
}

export interface SourceConfig {
  kind: SourceKind;
  /**
   * The tracker team key. Required for `linear` (its team key, e.g. "TJ"); empty
   * for source kinds that scope differently (GitHub Issues uses owner/repo).
   */
  team: string;
  /** Optional project within the team to scope eligibility to (Linear project name). */
  project?: string;
  /**
   * Optional `owner/repo` slug for `github-issues` when issues live in a
   * different repository than the checkout's origin remote.
   */
  repo?: string;
  /** Optional tracker state to move an item into when claiming it (Linear default: "In Progress"). */
  inProgressState?: string;
  /** Optional tracker state to move an item into on reset (Linear default: eligible.state, else "Todo"). */
  resetState?: string;
  /** Optional GitHub label added on claim and removed on reset/handback/decompose (`github-issues` only). */
  inProgressLabel?: string;
  /** Optional GitHub login assigned when handing a blocked item back to a human (`github-issues` only). */
  humanAssignee?: string;
  eligible: EligibleFilter;
}

export const AGENT_KINDS = ["claude-code", "antigravity", "muse", "codex"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export interface AgentConfig {
  /** Which headless coding agent connector to invoke. */
  kind: AgentKind;
  /** Path to the prompt file, relative to the config file. */
  prompt: string;
  /** Optional prompt file used on retries after a prior failed attempt. */
  retryPrompt?: string;
  /** Tool allowlist forwarded to connectors that support it. */
  allowedTools: string[];
  /** Optional tool denylist forwarded to connectors that support it (allowed in repo-committed configs). */
  disallowedTools?: string[];
  /** Optional model identifier forwarded to connectors that support it. */
  model?: string;
  /** Optional override for the agent CLI binary name or absolute path. */
  binary?: string;
  /** Optional extra CLI flags appended verbatim after connector-managed flags. */
  extraArgs?: string[];
}

/** A host-to-container bind mount configured in operator layers (`[backend].mounts`). */
export interface BackendMount {
  /** Absolute host path (or `~/...`) to bind-mount into the container. */
  host: string;
  /** Absolute target path inside the container (never `/work`, `/workspace`, or containing `..`). */
  container: string;
  /** Mount read-only. Defaults to true. */
  readonly: boolean;
}

export interface BackendConfig {
  kind: BackendKind;
  /** Container image, for backends that use one. */
  image?: string;
  /**
   * Whether `local-worktree` makes its worktrees from a clone ghostrail owns,
   * under this repo's state directory, rather than from your checkout.
   *
   * Defaults to true. Borrowing your checkout means deleting it breaks the
   * ghostrail, and your own `git gc` or branch cleanup reaches into a run's
   * workspace through the shared object store. Set false to keep the old
   * behavior, which costs no extra disk. Ignored by backends that already clone.
   */
  managedCheckout: boolean;
  /**
   * Operator-only host env var names to forward into container agent and gate
   * runs (names only, never values). Stripped from repo-committed configs.
   */
  forwardEnv?: string[];
  /**
   * Operator-only host bind mounts for container runs (read-only by default).
   * Stripped from repo-committed configs.
   */
  mounts?: BackendMount[];
}

export interface GateConfig {
  /** CI-mirror commands, run in order inside the workspace. */
  commands: string[];
}

/** Optional respond stage config: its own prompt for folding in feedback. */
export interface RespondConfigSection {
  /** Prompt file for the respond agent (reads `.ghostrail/feedback.md`). */
  prompt: string;
  /**
   * Comment authors the respond pass ignores, on top of the source kind's
   * built-in defaults and `GHOSTRAIL_SELF_LOGINS`. Bot logins, not
   * credentials, so they live in the config rather than the secrets file.
   */
  ignoreAuthors: string[];
  /**
   * Optional author logins explicitly allowed to trigger respond actions
   * regardless of their GitHub `authorAssociation`.
   */
  allowedAuthors?: readonly string[];
  /**
   * Optional GitHub `authorAssociation` values allowed to trigger respond
   * actions (defaults to OWNER, MEMBER, COLLABORATOR when omitted).
   */
  allowedAssociations?: readonly string[];
  /**
   * How often `watch` runs this pass, in milliseconds. Undefined when
   * `every = "off"`, which keeps `ghostrail respond` working by hand while
   * leaving it out of the watch loop.
   */
  everyMs?: number;
  /**
   * When true, after a successful revision push, add a `:rocket:` reaction to
   * handled GitHub comments (conversation and inline) and resolve handled
   * top-level Linear comment threads. Defaults to false.
   */
  ack?: boolean;
}

/**
 * Optional release stage: what "cut a release" means for this repo. Its
 * prompt owns every repo-specific step (bump the version, write the
 * changelog, publish, whatever else), so this section is small on purpose.
 */
export interface ReleaseConfig {
  /** Prompt file for the release agent. Unlike the other prompts, it is
   * expected to use git itself: committing the version bump and pushing the
   * tag *is* the release. */
  prompt: string;
}

/** Optional triage stage: decompose large issues into ordered sub-issues. */
export interface TriageConfig {
  /** Prompt file for the triage agent (which writes the decomposition plan). */
  prompt: string;
  /** Which issues form the triage queue (typically a `triage` label + assignee). */
  eligible: EligibleFilter;
  /**
   * How often `watch` runs this pass, in milliseconds. Undefined when
   * `every = "off"`, which keeps `ghostrail triage` working by hand while
   * leaving it out of the watch loop.
   */
  everyMs?: number;
}

/**
 * A guardrail spending cap: a positive USD amount, or `"unlimited"` to
 * disable the cap entirely. Applies to `budgetUsdPerItem` and
 * `maxCostUsdPerRun`.
 */
export type BudgetUsd = number | "unlimited";

export interface Guardrails {
  maxItemsPerRun: number;
  budgetUsdPerItem: BudgetUsd;
  /** Per-item wall-clock cap, in milliseconds (parsed from e.g. `"30m"`). */
  timeoutMs: number;
  maxCostUsdPerRun: BudgetUsd;
  /** Claim time-to-live, in milliseconds (parsed from e.g. `"2h"`). */
  claimTtlMs: number;
  /**
   * How many items a tick processes at once. Defaults to 1 (sequential, the
   * simple local default). Higher values provision that many isolated workspaces
   * concurrently; the per-tick total is still bounded by `maxItemsPerRun`.
   */
  concurrency: number;
  /**
   * How many consecutive "persistent" failures (a red gate, or the agent
   * itself reporting failure) an item may accrue before the factory stops
   * claiming it and hands it to a human. Optional so ad hoc `Guardrails`
   * literals built before this field existed keep compiling; a missing value
   * falls back to {@link DEFAULT_MAX_FAILURES} wherever retry decisions are made.
   */
  maxFailures?: number;
  /**
   * Same allowance as {@link Guardrails.maxFailures}, but for "transient"
   * failures (a provisioning error, an agent timeout) — counted separately so
   * a flake does not spend down the allowance a real dead end needs, and does
   * not give up too early on it either. Falls back to
   * {@link DEFAULT_MAX_TRANSIENT_FAILURES} when unset.
   */
  maxTransientFailures?: number;
  /**
   * Base delay, in milliseconds, of the exponential backoff applied after a
   * failed attempt: `retryBackoffMs * 2^(failures - 1)`, capped at
   * `retryBackoffCapMs`. Falls back to {@link DEFAULT_RETRY_BACKOFF_MS}.
   */
  retryBackoffMs?: number;
  /** Cap on the backoff computed from {@link Guardrails.retryBackoffMs}. Falls back to {@link DEFAULT_RETRY_BACKOFF_CAP_MS}. */
  retryBackoffCapMs?: number;
}

export interface OutputConfig {
  openPr: boolean;
  /** Open the PR as a draft (the content-factory default). */
  draft: boolean;
  /**
   * When true, open the PR as a draft and immediately mark it ready for review
   * (`gh pr ready`) so draft -> ready automations fire. Cannot be combined with `draft = true`.
   */
  openAsDraftThenReady?: boolean;
  /** Hard-defaults to false. A human owns every merge. */
  autoMerge: boolean;
  /** Prefix for work branches, e.g. `ghostrail/<id>-<slug>`. Neutral, not "fix". */
  branchPrefix: string;
  /** Default conventional-commit type when the agent does not declare one. */
  commitType: string;
  /** When true, pass `-s` / `--signoff` to git commits and merge commits for DCO-enforced repos. Defaults to false. */
  signoff?: boolean;
  /** Optional grace period (ms) after merge before a factory branch is pruned. */
  retainMergedBranchesMs?: number;
  /** Optional glob allowlist: when non-empty, every staged path must match at least one pattern. */
  allowedPaths?: string[];
  /** Optional glob denylist: no staged path may match any pattern in this list. */
  forbiddenPaths?: string[];
}

/** Defaults for the output block (neutral, work-type-agnostic). */
export const DEFAULT_BRANCH_PREFIX = "ghostrail";
export const DEFAULT_COMMIT_TYPE = "chore";

/**
 * Optional green-gate PR review settings (`[review]`): wait for CI and
 * configured automated reviewers before marking a PR ready and alerting a human.
 */
export interface ReviewGateConfig {
  /** Wait for PR CI checks to pass before alerting a human. Defaults to true. */
  waitForCi: boolean;
  /**
   * Automated PR reviewer check names or GitHub bot logins to wait for and
   * address before alerting a human (e.g. ["roborev", "coderabbitai[bot]"]).
   * Empty means CI alone determines green status.
   */
  reviewers: string[];
  /**
   * Maximum automatic CI and automated-review fix iterations per PR before
   * escalating to a human. Defaults to 3.
   */
  maxFixAttempts: number;
  /**
   * Open factory PRs as draft while CI and automated review are pending, then
   * mark ready for review once green. Defaults to true.
   */
  openAsDraftUntilGreen: boolean;
  /**
   * Optional GitHub username to request review from once the PR reaches green
   * status or escalates.
   */
  notifyAssignee?: string;
  /**
   * Grace window in milliseconds after a push before concluding that no CI or
   * reviewer checks will appear. Defaults to 60_000 (60s).
   */
  settleWindowMs: number;
}

export const DEFAULT_REVIEW_GATE: ReviewGateConfig = {
  waitForCi: true,
  reviewers: [],
  maxFixAttempts: 3,
  openAsDraftUntilGreen: true,
  settleWindowMs: 60_000,
};

/** Optional per-repository telemetry override (`[telemetry]` in `ghostrail.toml`). */
export interface TelemetryProjectConfig {
  /** Set false to disable CLI usage telemetry for this repository. Defaults to true. */
  enabled: boolean;
}

/** Optional run-store retention settings (`[retention]` in `ghostrail.toml`). */
export interface RetentionConfig {
  /** Set false to disable automatic run-store pruning during watch maintenance. Defaults to true. */
  enabled: boolean;
  /** Drop run rows older than this many ms (default 30d). Undefined disables row pruning. */
  retainRunsMs?: number;
  /** Drop events older than this many ms (default 30d). Undefined disables event pruning. */
  retainEventsMs?: number;
  /** Drop artifacts older than this many ms (default 30d). Undefined disables age-based artifact pruning. */
  retainArtifactsMs?: number;
  /** Cap total artifact bytes (default 256 MiB). Undefined disables the size cap. */
  maxArtifactBytes?: number;
}

export const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_RETENTION: RetentionConfig = {
  enabled: true,
  retainRunsMs: DEFAULT_RETENTION_MS,
  retainEventsMs: DEFAULT_RETENTION_MS,
  retainArtifactsMs: DEFAULT_RETENTION_MS,
  maxArtifactBytes: DEFAULT_MAX_ARTIFACT_BYTES,
};

/** Optional self-improvement pass (`[learn]` in `ghostrail.toml`). */
export interface LearnConfig {
  /** Prompt file for the learn agent (reads `.ghostrail/learn-context.md`). */
  prompt: string;
  /** Repo-relative paths or glob patterns the learn agent is allowed to edit. */
  targets: string[];
  /** Optional glob allowlist of repo files scanned as learning sources. */
  includePaths?: string[];
  /** Optional glob denylist of repo files skipped as learning sources. */
  excludePaths?: string[];
  /** Days of merged base-branch history scanned for human edits (default 90). */
  lookbackDays: number;
  /**
   * How often `watch` runs this pass, in milliseconds. Undefined when
   * `every = "off"`, which keeps `ghostrail learn` working by hand while
   * leaving it out of the watch loop.
   */
  everyMs?: number;
  /** Branch prefix for learn PRs, e.g. `learn/<id>` (default `"learn"`). */
  branchPrefix: string;
  /** Maximum candidates processed in one learn tick (default 5). */
  maxItemsPerRun: number;
  /** Run `[gate].commands` before committing when commands are configured (default true). */
  runGate: boolean;
}

export interface GhostrailConfig {
  factory: FactoryConfig;
  source: SourceConfig;
  agent: AgentConfig;
  backend: BackendConfig;
  gate: GateConfig;
  guardrails: Guardrails;
  output: OutputConfig;
  /** Names of global shared artifacts to stage into each run's workspace. */
  artifacts: string[];
  /** Optional respond stage config; when set, `ghostrail respond` uses its prompt. */
  respond?: RespondConfigSection;
  /** Optional triage stage config; `ghostrail triage` requires it. */
  triage?: TriageConfig;
  /** Optional learn stage config; `ghostrail learn` requires it. */
  learn?: LearnConfig;
  /** Optional release stage config; `ghostrail release` requires it. */
  release?: ReleaseConfig;
  /** Optional green-gate PR review config; when set, PRs wait for CI and automated reviewers. */
  review?: ReviewGateConfig;
  /** Optional telemetry opt-out config for this repository. */
  telemetry?: TelemetryProjectConfig;
  /** Optional run-store retention policy for periodic watch maintenance. */
  retention?: RetentionConfig;
}

/** Default agent tool allowlist: read + write files and run shell/search only. */
export const DEFAULT_ALLOWED_TOOLS: readonly string[] = [
  "Read",
  "Edit",
  "Write",
  "Bash",
  "Grep",
  "Glob",
];

/** See {@link Guardrails.maxFailures}. */
export const DEFAULT_MAX_FAILURES = 3;
/** See {@link Guardrails.maxTransientFailures}. */
export const DEFAULT_MAX_TRANSIENT_FAILURES = 5;
/** See {@link Guardrails.retryBackoffMs}. */
export const DEFAULT_RETRY_BACKOFF_MS = 10 * 60_000;
/** See {@link Guardrails.retryBackoffCapMs}. */
export const DEFAULT_RETRY_BACKOFF_CAP_MS = 4 * 3_600_000;

/** Guardrail defaults, carried over from the reference factory. */
export const DEFAULT_GUARDRAILS: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 30 * 60_000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 2 * 3_600_000,
  concurrency: 1,
  maxFailures: DEFAULT_MAX_FAILURES,
  maxTransientFailures: DEFAULT_MAX_TRANSIENT_FAILURES,
  retryBackoffMs: DEFAULT_RETRY_BACKOFF_MS,
  retryBackoffCapMs: DEFAULT_RETRY_BACKOFF_CAP_MS,
};

/**
 * How often `watch` runs each schedulable pass when its section sets no
 * `every`. Respond answers a human who is waiting, so it runs often; triage
 * and learn cost an agent run and are not urgent, so they run less often.
 */
export const DEFAULT_RESPOND_EVERY_MS = 5 * 60_000;
export const DEFAULT_TRIAGE_EVERY_MS = 30 * 60_000;
export const DEFAULT_LEARN_EVERY_MS = 30 * 60_000;
export const DEFAULT_LEARN_LOOKBACK_DAYS = 90;
export const DEFAULT_LEARN_BRANCH_PREFIX = "learn";
export const DEFAULT_LEARN_MAX_ITEMS = 5;

export const DEFAULT_BASE_BRANCH = "main";
export const DEFAULT_BACKEND_KIND: BackendKind = "local-worktree";

/**
 * Whether local-worktree owns its clone. On by default: borrowing the
 * operator's checkout is what made deleting it break the ghostrail.
 */
export const DEFAULT_MANAGED_CHECKOUT = true;

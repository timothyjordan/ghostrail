/**
 * Pure check functions: each takes already-gathered facts and returns a
 * {@link DoctorCheck} (or one per item, for the checks that repeat per prompt).
 * No I/O here — see probes.ts for that — so every rule is testable without a
 * container, a tracker, or the network. Rules are documented in
 * specs/doctor-command.spec.md.
 */

import type { AgentConnector, AuthProbeResult } from "../agent/connector.js";
import { DEFAULT_CONTAINER_IMAGE } from "../backend/docker.js";
import { checkIsolationPolicy } from "../backend/policy.js";
import type { ConfigError } from "../config/result.js";
import type { BackendConfig, BackendKind } from "../config/schema.js";
import type { RunRow } from "../store/events.js";
import type { DoctorCheck } from "./types.js";

export function checkConfig(
  parsed: { ok: true } | { ok: false; errors: readonly ConfigError[] },
): DoctorCheck {
  const id = "config";
  const label = "config";
  if (parsed.ok) {
    return { id, label, status: "pass", detail: "ghostrail.toml parses" };
  }
  const detail = parsed.errors
    .map((error) => `config error at ${error.path || "(root)"}: ${error.message}`)
    .join("; ");
  return {
    id,
    label,
    status: "fail",
    detail,
    fix: `fix ${parsed.errors.length === 1 ? "the error" : "these errors"} in ghostrail.toml`,
  };
}

export type PromptField =
  | "agent.prompt"
  | "respond.prompt"
  | "triage.prompt"
  | "learn.prompt"
  | "release.prompt";

export interface PromptFact {
  field: PromptField;
  path: string;
  exists: boolean;
  committed: boolean;
  /** True when prompts live in an external greenroom directory outside the repo. */
  external?: boolean;
}

/** One check per configured prompt path: exists on disk, and is committed (unless external). */
export function checkPrompt(fact: PromptFact): DoctorCheck {
  const id = `prompt:${fact.field}`;
  const label = `prompt (${fact.field})`;
  if (!fact.exists) {
    return {
      id,
      label,
      status: "fail",
      detail: `${fact.path} does not exist`,
      fix: `create ${fact.path}`,
    };
  }
  if (fact.external) {
    return { id, label, status: "pass", detail: `${fact.path} exists (external config)` };
  }
  if (!fact.committed) {
    return {
      id,
      label,
      status: "fail",
      detail: `${fact.path} exists but is not committed; a fresh clone or worktree will not have it`,
      fix: `git add ${fact.path} && git commit`,
    };
  }
  return { id, label, status: "pass", detail: `${fact.path} exists and is committed` };
}

/** Package-manager subcommands that are not a `package.json` script name. */
const PACKAGE_MANAGER_BUILTINS = new Set([
  "install",
  "ci",
  "add",
  "remove",
  "rm",
  "dlx",
  "exec",
  "create",
  "init",
  "link",
  "unlink",
  "publish",
  "update",
  "outdated",
  "list",
  "ls",
  "why",
  "store",
  "prune",
  "audit",
  "dedupe",
  "pack",
  "patch",
  "rebuild",
]);

/**
 * The `package.json` script name a gate command invokes, if it looks like a
 * package-manager script invocation (`pnpm <script>`, `npm run <script>`,
 * `yarn <script>`); undefined for anything else, including a package-manager
 * builtin like `pnpm install`. Best-effort: a command this misses is simply not
 * checked further, never reported as broken on a guess.
 */
export function scriptNameOf(command: string): string | undefined {
  const [head, ...rest] = command.trim().split(/\s+/);
  const next = rest[0];
  if (head === "pnpm" || head === "yarn") {
    if (next === undefined || next.startsWith("-")) return undefined;
    if (next === "run") return rest[1];
    if (PACKAGE_MANAGER_BUILTINS.has(next)) return undefined;
    return next;
  }
  if (head === "npm") {
    if (next !== "run" && next !== "run-script") return undefined;
    return rest[1];
  }
  return undefined;
}

/** Gate commands that name a `package.json` script the project does not have. */
export function unresolvedGateCommands(
  commands: readonly string[],
  scripts: Record<string, unknown> | undefined,
): string[] {
  if (scripts === undefined) return [];
  const unresolved: string[] = [];
  for (const command of commands) {
    const script = scriptNameOf(command);
    if (script !== undefined && !(script in scripts)) unresolved.push(command);
  }
  return unresolved;
}

export function checkGate(
  commands: readonly string[],
  scripts: Record<string, unknown> | undefined,
): DoctorCheck {
  const id = "gate";
  const label = "gate";
  if (commands.length === 0) {
    return {
      id,
      label,
      status: "fail",
      detail: "[gate].commands is empty; nothing verifies an agent's changes",
      fix: "add CI-mirroring commands to [gate].commands in ghostrail.toml",
    };
  }
  const unresolved = unresolvedGateCommands(commands, scripts);
  if (unresolved.length > 0) {
    return {
      id,
      label,
      status: "warn",
      detail: `no matching package.json script for: ${unresolved.join(", ")}`,
      fix: "add the missing script(s) to package.json, or fix the gate command",
    };
  }
  return { id, label, status: "pass", detail: `${commands.length} gate command(s) configured` };
}

export interface BackendFacts {
  kind: BackendKind;
  image?: string;
  quick: boolean;
  /** undefined only when `quick` skipped the probe. */
  dockerAvailable?: boolean;
  /** undefined when `quick` skipped, docker is unreachable, or no custom image is configured. */
  imagePresent?: boolean;
}

export function checkBackend(facts: BackendFacts): DoctorCheck {
  const id = "backend";
  const label = "backend";
  if (facts.kind !== "container") {
    return { id, label, status: "pass", detail: `${facts.kind} needs no image` };
  }
  if (facts.quick) {
    return { id, label, status: "warn", detail: "skipped docker/image checks (--quick)" };
  }
  if (facts.dockerAvailable === false) {
    return {
      id,
      label,
      status: "fail",
      detail: "docker is not reachable",
      fix: "start Docker; `docker version` should succeed",
    };
  }
  if (facts.image === undefined) {
    return {
      id,
      label,
      status: "warn",
      detail: `using the default ${DEFAULT_CONTAINER_IMAGE} image, which has no node, pnpm, git, gh, or claude, so a run will provision and then fail at the gate`,
      fix: "set [backend].image, or build the shipped image with `ghostrail image build`",
    };
  }
  if (facts.imagePresent === false) {
    return {
      id,
      label,
      status: "fail",
      detail: `image ${facts.image} not found locally`,
      fix: `ghostrail image build --tag ${facts.image}`,
    };
  }
  return { id, label, status: "pass", detail: `image ${facts.image} present, docker reachable` };
}

export interface ClaudeProfileFacts {
  present: boolean;
  /** Skills requested via `--pin` at `claude-setup` time, not installed. */
  missingPins: string[];
}

export function checkClaudeProfile(facts: ClaudeProfileFacts): DoctorCheck {
  const id = "claude-profile";
  const label = "claude profile";
  if (!facts.present) {
    return {
      id,
      label,
      status: "pass",
      detail: "no ghostrail Claude profile in use; runs use your normal ~/.claude",
    };
  }
  const redirectNote =
    "runs redirect HOME (and pass --settings) at this profile, which carries no " +
    ".credentials.json by design, so only ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN " +
    "survive that redirect; an interactive login in your real home is invisible to the agent";
  if (facts.missingPins.length > 0) {
    return {
      id,
      label,
      status: "warn",
      detail: `${redirectNote}. Requested via --pin but not installed: ${facts.missingPins.join(", ")}`,
      fix: `ghostrail claude-setup --pin ${facts.missingPins.join(" --pin ")} --write`,
    };
  }
  return { id, label, status: "pass", detail: redirectNote };
}

export type CredentialShape = "unset" | "blank" | "set";

/** Whether a raw env value is unset, present-but-blank, or a real value. Never returns the value. */
export function classifyCredential(value: string | undefined): CredentialShape {
  if (value === undefined) return "unset";
  return value.trim().length === 0 ? "blank" : "set";
}

export function checkClaudeAuthCredential(
  anthropicApiKey: string | undefined,
  oauthToken: string | undefined,
): DoctorCheck {
  const id = "credential:claude-auth";
  const label = "credential (claude auth)";
  const apiKey = classifyCredential(anthropicApiKey);
  const oauth = classifyCredential(oauthToken);

  if (apiKey === "blank") {
    return {
      id,
      label,
      status: "fail",
      detail: "ANTHROPIC_API_KEY is set but empty",
      fix: "unset ANTHROPIC_API_KEY or give it a real value",
    };
  }
  if (oauth === "blank") {
    return {
      id,
      label,
      status: "fail",
      detail: "CLAUDE_CODE_OAUTH_TOKEN is set but empty",
      fix: "unset CLAUDE_CODE_OAUTH_TOKEN, or run `claude setup-token`",
    };
  }
  if (apiKey === "unset" && oauth === "unset") {
    return {
      id,
      label,
      status: "fail",
      detail: "neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set",
      fix: "run `claude setup-token`, or set ANTHROPIC_API_KEY",
    };
  }
  if (apiKey === "set" && oauth === "set") {
    return {
      id,
      label,
      status: "warn",
      detail:
        "ANTHROPIC_API_KEY is set alongside CLAUDE_CODE_OAUTH_TOKEN; the API key wins, so a stale key silently beats a good token",
      fix: "unset ANTHROPIC_API_KEY to bill the Pro/Max subscription via the OAuth token",
    };
  }
  return {
    id,
    label,
    status: "pass",
    detail: `using ${apiKey === "set" ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"}`,
  };
}

export function checkLinearCredential(linearApiKey: string | undefined): DoctorCheck {
  const id = "credential:linear";
  const label = "credential (linear)";
  const shape = classifyCredential(linearApiKey);
  if (shape === "unset") {
    return {
      id,
      label,
      status: "fail",
      detail: "LINEAR_API_KEY is not set; required for every run",
      fix: "ghostrail secrets-setup --write",
    };
  }
  if (shape === "blank") {
    return {
      id,
      label,
      status: "fail",
      detail: "LINEAR_API_KEY is set but empty",
      fix: "unset LINEAR_API_KEY or give it a real value",
    };
  }
  return { id, label, status: "pass", detail: "LINEAR_API_KEY is set" };
}

export interface GithubCredentialOptions {
  /** True when GitHub is the active issue tracker (`[source].kind = "github-issues"`). */
  required?: boolean;
  /** True when host `gh auth status` succeeded (from `probeVcs`). */
  hostGhAuth?: boolean;
  /** Active backend kind, used to warn when `container` runs lack `GH_TOKEN`. */
  backendKind?: BackendKind;
  /** True under `--quick`, when `gh auth status` was skipped. */
  quick?: boolean;
}

export function checkGithubCredential(
  ghToken: string | undefined,
  githubToken: string | undefined,
  options?: GithubCredentialOptions,
): DoctorCheck {
  const id = "credential:github";
  const label = "credential (github)";
  const gh = classifyCredential(ghToken);
  const github = classifyCredential(githubToken);
  if (gh === "blank") {
    return {
      id,
      label,
      status: "fail",
      detail: "GH_TOKEN is set but empty",
      fix: "unset GH_TOKEN or give it a real value",
    };
  }
  if (github === "blank") {
    return {
      id,
      label,
      status: "fail",
      detail: "GITHUB_TOKEN is set but empty",
      fix: "unset GITHUB_TOKEN or give it a real value",
    };
  }
  if (gh === "unset" && github === "unset") {
    if (options?.hostGhAuth === true) {
      if (options.backendKind === "container") {
        return {
          id,
          label,
          status: "warn",
          detail:
            "using host `gh` login (no GH_TOKEN or GITHUB_TOKEN set); container HTTPS pushes and release passes need GH_TOKEN",
          fix: "run `ghostrail secrets-setup --write` to set GH_TOKEN, or switch to local-worktree to use your host `gh` and `git` logins",
        };
      }
      return {
        id,
        label,
        status: "pass",
        detail: "using host `gh` login (no GH_TOKEN or GITHUB_TOKEN set)",
      };
    }
    if (options?.quick === true) {
      return {
        id,
        label,
        status: "warn",
        detail: "no GH_TOKEN or GITHUB_TOKEN set; skipped `gh auth status` (--quick)",
        fix: "run `ghostrail doctor` without --quick to verify your `gh` login, or run `ghostrail secrets-setup --write` to set GH_TOKEN",
      };
    }
    if (options?.required === true) {
      return {
        id,
        label,
        status: "fail",
        detail:
          "neither GH_TOKEN nor GITHUB_TOKEN is set, and `gh` is not authenticated; required for github-issues source",
        fix: "run `gh auth login` (for local-worktree) or `ghostrail secrets-setup --write` to set GH_TOKEN",
      };
    }
    return {
      id,
      label,
      status: "warn",
      detail:
        "neither GH_TOKEN nor GITHUB_TOKEN is set, and `gh` is not authenticated; publishing a PR will fail",
      fix: "run `gh auth login` (for local-worktree) or `ghostrail secrets-setup --write` to set GH_TOKEN",
    };
  }
  return {
    id,
    label,
    status: "pass",
    detail: `using ${gh === "set" ? "GH_TOKEN" : "GITHUB_TOKEN"}`,
  };
}

export type ClaudeProbeResult =
  | { kind: "skipped" }
  | { kind: "ok" }
  | { kind: "invalid-token" }
  | { kind: "error"; message: string }
  | { kind: "not-run" };

export function checkClaudeProbe(result: ClaudeProbeResult, backendKind: BackendKind): DoctorCheck {
  const id = "probe:claude-auth";
  const label = "probe (claude auth)";
  switch (result.kind) {
    case "not-run":
      return {
        id,
        label,
        status: "warn",
        detail: "not run: no claude credential is set",
      };
    case "skipped":
      return {
        id,
        label,
        status: "warn",
        detail: "skipped (--quick); presence of a credential does not mean it authenticates",
      };
    case "ok":
      return {
        id,
        label,
        status: "pass",
        detail: `claude -p answered inside the configured backend (${backendKind})`,
      };
    case "invalid-token":
      return {
        id,
        label,
        status: "fail",
        detail: `claude -p failed inside the configured backend (${backendKind}): 401 Invalid bearer token`,
        fix: "the token is expired or revoked; run `claude setup-token`",
      };
    case "error":
      return {
        id,
        label,
        status: "fail",
        detail: `claude -p failed inside the configured backend (${backendKind}): ${result.message}`,
      };
  }
}

export type LinearProbeResult =
  | { kind: "skipped" }
  | { kind: "ok" }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string }
  | { kind: "not-run"; reason: string };

export function checkLinearProbe(result: LinearProbeResult): DoctorCheck {
  const id = "probe:linear-auth";
  const label = "probe (linear auth)";
  switch (result.kind) {
    case "not-run":
      return { id, label, status: "warn", detail: `not run: ${result.reason}` };
    case "skipped":
      return { id, label, status: "warn", detail: "skipped (--quick)" };
    case "ok":
      return { id, label, status: "pass", detail: "LINEAR_API_KEY authenticated" };
    case "unauthorized":
      return {
        id,
        label,
        status: "fail",
        detail: "LINEAR_API_KEY was rejected (unauthorized)",
        fix: "generate a new key at Linear Settings > Security & Access",
      };
    case "error":
      return {
        id,
        label,
        status: "fail",
        detail: `LINEAR_API_KEY probe failed: ${result.message}`,
      };
  }
}

export type GitHubProbeResult =
  | { kind: "skipped" }
  | { kind: "ok" }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string }
  | { kind: "not-run"; reason: string };

export function checkGithubProbe(result: GitHubProbeResult): DoctorCheck {
  const id = "probe:github-auth";
  const label = "probe (github auth)";
  switch (result.kind) {
    case "not-run":
      return { id, label, status: "warn", detail: `not run: ${result.reason}` };
    case "skipped":
      return { id, label, status: "warn", detail: "skipped (--quick)" };
    case "ok":
      return { id, label, status: "pass", detail: "GitHub Issues API authenticated" };
    case "unauthorized":
      return {
        id,
        label,
        status: "fail",
        detail: "GitHub authentication was rejected (unauthorized)",
        fix: "run `gh auth login` with repo scope, or refresh GH_TOKEN / GITHUB_TOKEN with repo / Issues read-write access",
      };
    case "error":
      return {
        id,
        label,
        status: "fail",
        detail: `GitHub Issues probe failed: ${result.message}`,
      };
  }
}

const HISTORY_SAMPLE = 5;

export interface IgnoredAuthorsFacts {
  /** The resolved ignore list (built-ins + config + env), already lowercased. */
  ignored: readonly string[];
  /** True when the configured source kind has built-in bots to ignore. */
  sourceHasKnownBot: boolean;
  /**
   * Distinct comment authors seen on open factory PRs that the pass would act
   * on: neither ignored nor carrying the ghostrail marker. Empty when the
   * probe did not run (`--quick`, or no GitHub credential).
   */
  unfilteredAuthors: readonly string[];
}

const KNOWN_BOT_LOGINS = new Set([
  "github-actions",
  "copilot-pull-request-reviewer",
  "gemini-code-assist",
  "dependabot",
  "renovate",
  "changeset-bot",
  "codecov",
  "sonarcloud",
  "netlify",
  "vercel",
  "coderabbit",
  "coderabbitai",
  "roborev",
  "greptile",
  "sourcery",
  "qodo",
  "mergify",
  "linear",
]);

/** Whether a GitHub login looks like an automated bot account rather than a human reviewer. */
export function isBotLikeAuthor(author: string): boolean {
  const normalized = author.trim().toLowerCase();
  if (normalized.endsWith("[bot]") || normalized.endsWith("-bot") || normalized.endsWith("_bot")) {
    return true;
  }
  return KNOWN_BOT_LOGINS.has(normalized);
}

/**
 * Whether the respond pass is filtering the bots that comment on its PRs.
 *
 * The failure this catches is quiet and expensive: an unfiltered bot comment
 * is read as human feedback, so the agent is handed a linkback (the issue's
 * own description) as a review, once per open PR. See
 * specs/respond-comment-filtering.spec.md.
 */
export function checkRespondIgnoreAuthors(facts: IgnoredAuthorsFacts): DoctorCheck {
  const id = "respond:ignore-authors";
  const label = "respond comment filter";
  if (facts.ignored.length > 0) {
    const unfilteredBots = facts.unfilteredAuthors.filter(isBotLikeAuthor);
    if (unfilteredBots.length > 0) {
      return {
        id,
        label,
        status: "warn",
        detail: `open factory PRs carry comments from bot(s) ${unfilteredBots.join(", ")}, and respond would act on them`,
        fix: `add any bot among them to [respond].ignore_authors, e.g. ignore_authors = ["${unfilteredBots[0]}"]`,
      };
    }
    return {
      id,
      label,
      status: "pass",
      detail: `ignoring comments from ${facts.ignored.join(", ")}`,
    };
  }
  if (facts.sourceHasKnownBot) {
    return {
      id,
      label,
      status: "warn",
      detail: "this source's bot comments on every factory PR, and nothing is being ignored",
      fix: 'set [respond].ignore_authors in ghostrail.toml, e.g. ignore_authors = ["linear"]',
    };
  }
  if (facts.unfilteredAuthors.length > 0) {
    return {
      id,
      label,
      status: "warn",
      detail: `open factory PRs carry comments from ${facts.unfilteredAuthors.join(", ")}, and respond would act on all of them`,
      fix: `add any bot among them to [respond].ignore_authors, e.g. ignore_authors = ["${facts.unfilteredAuthors[0]}"]`,
    };
  }
  return {
    id,
    label,
    status: "pass",
    detail: "no comment authors to filter",
  };
}

export function checkHistory(rows: readonly RunRow[]): DoctorCheck {
  const id = "history";
  const label = "recent history";
  if (rows.length === 0) {
    return {
      id,
      label,
      status: "pass",
      detail: "no run history yet (the store is empty or absent, not evidence of health)",
    };
  }
  const sample = rows.slice(0, HISTORY_SAMPLE);
  const states = sample.map((row) => row.state ?? "unknown").join(", ");
  const mostRecent = sample[0];
  if (mostRecent?.state === "failed") {
    const error = mostRecent.error ?? "no error was recorded for it";
    return {
      id,
      label,
      status: "warn",
      detail: `recent runs: ${states}. The most recent run failed: ${error}`,
    };
  }
  return { id, label, status: "pass", detail: `recent runs: ${states}` };
}

export interface VcsFacts {
  gitAvailable: boolean;
  hasOriginRemote: boolean;
  worktreeDirWritable: boolean;
  githubAuthAvailable: boolean;
  openPr: boolean;
  quick?: boolean;
}

export function checkVcs(facts: VcsFacts): DoctorCheck {
  const id = "component:vcs";
  const label = "vcs & worktree";
  const component = "vcs" as const;
  if (!facts.gitAvailable) {
    return {
      id,
      label,
      component,
      status: "fail",
      detail: "git is not available on PATH",
      fix: "install git and ensure `git --version` succeeds",
    };
  }
  if (!facts.hasOriginRemote) {
    return {
      id,
      label,
      component,
      status: "fail",
      detail: "no origin git remote configured in this repository",
      fix: "configure an origin remote with `git remote add origin <url>`",
    };
  }
  if (!facts.worktreeDirWritable) {
    return {
      id,
      label,
      component,
      status: "fail",
      detail: "repository worktree directory is not writable",
      fix: "check filesystem permissions on the repository and ghostrail state directory",
    };
  }
  if (!facts.githubAuthAvailable) {
    if (facts.quick) {
      return {
        id,
        label,
        component,
        status: "warn",
        detail: "no GH_TOKEN or GITHUB_TOKEN set; skipped `gh auth status` (--quick)",
        fix: "run `ghostrail secrets-setup --write` to set GH_TOKEN or run `ghostrail doctor` without --quick",
      };
    }
    return {
      id,
      label,
      component,
      status: facts.openPr ? "fail" : "warn",
      detail: facts.openPr
        ? "GitHub authentication is missing while [output].open_pr = true"
        : "GitHub authentication is not configured (optional while [output].open_pr = false)",
      fix: "run `ghostrail secrets-setup --write` to set GH_TOKEN or run `gh auth login`",
    };
  }
  return {
    id,
    label,
    component,
    status: "pass",
    detail: "git, origin remote, worktree directory, and GitHub auth are ready",
  };
}

export interface CiFacts {
  workflows: readonly string[];
  hasRecentCheckRuns: boolean;
}

export function checkCi(facts: CiFacts): DoctorCheck {
  const id = "component:ci";
  const label = "ci checks";
  const component = "ci" as const;
  if (facts.workflows.length > 0) {
    return {
      id,
      label,
      component,
      status: "pass",
      detail: `CI workflow(s) detected: ${facts.workflows.join(", ")}`,
    };
  }
  if (facts.hasRecentCheckRuns) {
    return {
      id,
      label,
      component,
      status: "pass",
      detail: "recent CI check runs detected on the default branch",
    };
  }
  return {
    id,
    label,
    component,
    status: "warn",
    detail:
      "no CI workflow files or recent check runs detected; local [gate] still runs before push, while PR CI is required for green-gate verification",
    fix: "add a GitHub Actions workflow under .github/workflows/ci.yml running your [gate].commands on pull_request",
  };
}

export interface PrReviewFacts {
  configuredReviewers: readonly string[];
  detectedReviewers: readonly string[];
}

export function checkPrReview(facts: PrReviewFacts): DoctorCheck {
  const id = "component:pr-review";
  const label = "automated pr review";
  const component = "pr-review" as const;
  if (facts.configuredReviewers.length > 0) {
    const detectedNote =
      facts.detectedReviewers.length > 0
        ? ` (detected: ${facts.detectedReviewers.join(", ")})`
        : "";
    return {
      id,
      label,
      component,
      status: "pass",
      detail: `configured [review].reviewers: ${facts.configuredReviewers.join(", ")}${detectedNote}`,
    };
  }
  if (facts.detectedReviewers.length > 0) {
    const sample = facts.detectedReviewers.map((r) => `"${r}"`).join(", ");
    return {
      id,
      label,
      component,
      status: "warn",
      detail: `detected external PR reviewer(s) (${facts.detectedReviewers.join(", ")}) not listed in [review].reviewers`,
      fix: `add [review] with reviewers = [${sample}] in ghostrail.toml so Ghostrail waits for and fixes their findings`,
    };
  }
  return {
    id,
    label,
    component,
    status: "warn",
    detail:
      "no automated PR reviewer configured or detected; Ghostrail integrates via standard GitHub checks and reviews and does not bundle external reviewers",
    fix: 'connect an external PR reviewer (such as RoboRev or CodeRabbit) on GitHub and list its check or bot login under [review].reviewers (e.g. reviewers = ["roborev"])',
  };
}

export interface AgentsMdFacts {
  hasAgentsMd: boolean;
  hasReporig: boolean;
  hasPrecedenceNote: boolean;
}

export function checkAgentsMd(facts: AgentsMdFacts): DoctorCheck {
  const id = "component:agents-md";
  const label = "agents & reporig";
  const component = "workflow" as const;
  if (!facts.hasAgentsMd) {
    return {
      id,
      label,
      component,
      status: "warn",
      detail: "no AGENTS.md found at the repository root",
      fix: "run `reporig` (`npx reporig` or the reporig skill) to scaffold AGENTS.md workflow rules, verification commands, and agent guidance",
    };
  }
  const reporigNote = facts.hasReporig ? " (reporig detected)" : "";
  const precedenceNote = facts.hasPrecedenceNote
    ? "with unattended factory precedence note"
    : "runtime unattended preamble handles interactive-rule overrides automatically";
  return {
    id,
    label,
    component,
    status: "pass",
    detail: `AGENTS.md present${reporigNote}; ${precedenceNote}`,
  };
}

/** Surface an advisory when a self-sandboxed agent is wrapped in a container backend. */
export function checkIsolationAdvisory(
  backend: BackendConfig,
  connector: AgentConnector,
): DoctorCheck {
  const advisory = checkIsolationPolicy(backend, connector);
  return {
    id: "backend:isolation",
    label: "isolation policy",
    status: advisory.level === "warn" ? "warn" : "pass",
    detail: advisory.detail,
    ...(advisory.fix === undefined ? {} : { fix: advisory.fix }),
  };
}

const AGY_ADC_AUTH_KEY = "AGY_ADC_AUTH";
const DEPRECATED_ANTIGRAVITY_API_KEY = "ANTIGRAVITY_API_KEY";

function parseBooleanFlag(value: string): "true" | "false" | "invalid" {
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return "true";
  if (normalized === "false" || normalized === "0") return "false";
  return "invalid";
}

/** Check environment credentials for the active agent connector. */
export function checkAgentAuthCredential(
  connector: AgentConnector,
  env: Record<string, string | undefined>,
  backendKind?: BackendKind,
): DoctorCheck {
  if (connector.kind === "claude-code") {
    return checkClaudeAuthCredential(env.ANTHROPIC_API_KEY, env.CLAUDE_CODE_OAUTH_TOKEN);
  }
  const id = `credential:${connector.kind}-auth`;
  const label = `credential (${connector.kind} auth)`;
  const vars = connector.capabilities.authEnvVars;

  for (const key of vars) {
    if (classifyCredential(env[key]) === "blank") {
      return {
        id,
        label,
        status: "fail",
        detail: `${key} is set but empty`,
        fix: `unset ${key} or give it a real value`,
      };
    }
  }

  let invalidAdcWarning: DoctorCheck | undefined;
  for (const key of vars) {
    if (classifyCredential(env[key]) !== "set") continue;
    if (key === AGY_ADC_AUTH_KEY) {
      const parsed = parseBooleanFlag(env[key] ?? "");
      if (parsed === "true") {
        if (backendKind === "container") {
          return {
            id,
            label,
            status: "warn",
            detail: `${AGY_ADC_AUTH_KEY} is set, but container runs also require Google Cloud ADC credentials mounted into the container`,
            fix: "mount your ADC credentials via [backend].mounts, or switch to local-worktree to use your host `agy` login",
          };
        }
        return {
          id,
          label,
          status: "pass",
          detail: `using ${key}`,
        };
      }
      if (parsed === "invalid") {
        invalidAdcWarning = {
          id,
          label,
          status: "warn",
          detail: `${AGY_ADC_AUTH_KEY} is set to an unrecognized value; \`agy\` expects \`true\` to enable ADC`,
          fix: `set ${AGY_ADC_AUTH_KEY}=true or unset ${AGY_ADC_AUTH_KEY}`,
        };
      }
      continue;
    }
    if (
      connector.kind === "antigravity" &&
      key === "GEMINI_API_KEY" &&
      backendKind === "container"
    ) {
      return {
        id,
        label,
        status: "pass",
        detail:
          'using GEMINI_API_KEY (ensure "modelProvider": "gemini" is configured in the container\'s ~/.gemini/antigravity-cli/settings.json)',
      };
    }
    return {
      id,
      label,
      status: "pass",
      detail: `using ${key}`,
    };
  }

  if (invalidAdcWarning !== undefined) {
    return invalidAdcWarning;
  }

  if (
    connector.kind === "antigravity" &&
    classifyCredential(env[DEPRECATED_ANTIGRAVITY_API_KEY]) === "set"
  ) {
    return {
      id,
      label,
      status: "warn",
      detail: `${DEPRECATED_ANTIGRAVITY_API_KEY} is ignored by \`agy\``,
      fix: `remove ${DEPRECATED_ANTIGRAVITY_API_KEY} and sign in with \`agy\` (subscription), or set GEMINI_API_KEY (with "modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json) or ${AGY_ADC_AUTH_KEY}=true`,
    };
  }

  const varList = vars.join(" or ");
  if (backendKind === "container") {
    const fix =
      connector.kind === "antigravity"
        ? 'switch to local-worktree to use your host `agy` login, or set GEMINI_API_KEY with "modelProvider": "gemini" in the container\'s ~/.gemini/antigravity-cli/settings.json (or mount ADC credentials via [backend].mounts with AGY_ADC_AUTH=true)'
        : vars.length > 0
          ? `set ${vars[0]}, or switch to local-worktree to use your host \`${connector.capabilities.defaultBinary}\` login`
          : `switch to local-worktree to use your host \`${connector.capabilities.defaultBinary}\` login`;
    return {
      id,
      label,
      status: "warn",
      detail: `no ${varList} env var set; container runs cannot access host CLI logins unless mounted`,
      fix,
    };
  }

  return {
    id,
    label,
    status: "pass",
    detail:
      vars.length > 0
        ? `using host \`${connector.capabilities.defaultBinary}\` login (no ${varList} env var set)`
        : `using host \`${connector.capabilities.defaultBinary}\` login`,
  };
}

export type AgentProbeOutcome = { kind: "skipped" } | { kind: "result"; result: AuthProbeResult };

/** Format a connector's auth probe outcome into a DoctorCheck. */
export function checkAgentProbe(
  connector: AgentConnector,
  outcome: AgentProbeOutcome,
  backendKind: BackendKind,
): DoctorCheck {
  const id = `probe:${connector.kind}-auth`;
  const label = `probe (${connector.kind} auth)`;
  if (outcome.kind === "skipped") {
    return {
      id,
      label,
      status: "warn",
      detail: "skipped (--quick); presence of a credential does not mean it authenticates",
    };
  }
  return {
    id,
    label,
    status: outcome.result.status,
    detail: `${outcome.result.detail} (${backendKind})`,
    ...(outcome.result.fix === undefined ? {} : { fix: outcome.result.fix }),
  };
}

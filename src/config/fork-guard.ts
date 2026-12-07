import { canonicalRepoId } from "../global/repo-id.js";
import { parseRepoSlug } from "../publish/gh.js";
import { parseTomlTable } from "./load.js";

export type ForkSafetyResult =
  | { safe: true }
  | {
      safe: false;
      /** Human-readable explanation of each inherited upstream binding detected. */
      reasons: string[];
      /** Dotted TOML keys in committed `ghostrail.toml` that appear inherited from upstream. */
      inheritedKeys: string[];
      originSlug?: string;
      upstreamSlug?: string;
    };

export interface ForkSafetyOptions {
  /** Committed `<repo>/ghostrail.toml` text. */
  repoToml: string;
  /** Optional per-repo deployment config text (`~/.config/ghostrail/repos/<id>/config.toml`). */
  deploymentToml?: string;
  /** The checkout's `git remote get-url origin`, if available. */
  originUrl?: string;
}

function asTable(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function hasKey(table: Record<string, unknown> | undefined, key: string): boolean {
  return table !== undefined && Object.prototype.hasOwnProperty.call(table, key);
}

/**
 * Detect whether a committed `ghostrail.toml` carries upstream deployment
 * bindings that do not match this checkout's `origin` and have not been
 * overridden in the local per-repo deployment config (TJ-1590 / TJ-2140).
 *
 * Rules:
 * - If committed `[factory].source` points at a remote repo whose canonical ID
 *   differs from `originUrl`, and deployment config does not override
 *   `factory.source`, this checkout is a fork inheriting upstream config.
 *   Any un-overridden `source.team`, `source.project`, `source.repo`, and
 *   `review.notify_assignee` in `ghostrail.toml` are also flagged.
 * - If committed `[source].repo` (`owner/repo`) differs from `originUrl`'s
 *   slug, and deployment config does not override `source.repo`, flag it.
 * - An OSS repo using `github-issues` with no hardcoded `source.repo` and no
 *   mismatched `factory.source` is always safe and resolves against the fork's
 *   own `origin`.
 */
export function checkForkSafety(options: ForkSafetyOptions): ForkSafetyResult {
  if (options.originUrl === undefined || options.originUrl.trim().length === 0) {
    return { safe: true };
  }
  const originCanonical = canonicalRepoId(options.originUrl);
  const originSlug = parseRepoSlug(options.originUrl)?.toLowerCase();
  if (originCanonical === undefined && originSlug === undefined) {
    return { safe: true };
  }

  const repoParsed = parseTomlTable(options.repoToml, "config");
  if (!repoParsed.ok) return { safe: true };
  const repo = repoParsed.value;

  const deployParsed =
    options.deploymentToml === undefined
      ? undefined
      : parseTomlTable(options.deploymentToml, "deployment config");
  const deploy = deployParsed?.ok ? deployParsed.value : undefined;

  const repoFactory = asTable(repo.factory);
  const deployFactory = asTable(deploy?.factory);
  const repoSource = asTable(repo.source);
  const deploySource = asTable(deploy?.source);
  const repoReview = asTable(repo.review);
  const deployReview = asTable(deploy?.review);

  const reasons: string[] = [];
  const inheritedKeys: string[] = [];
  let upstreamSlug: string | undefined;

  const committedFactorySource = asNonEmptyString(repoFactory?.source);
  let isForkByFactorySource = false;
  if (committedFactorySource !== undefined) {
    const upstreamCanonical = canonicalRepoId(committedFactorySource);
    const parsedUpstreamSlug = parseRepoSlug(committedFactorySource)?.toLowerCase();
    const isMismatch =
      parsedUpstreamSlug !== undefined && originSlug !== undefined
        ? parsedUpstreamSlug !== originSlug
        : upstreamCanonical !== undefined &&
          originCanonical !== undefined &&
          upstreamCanonical !== originCanonical;
    if (isMismatch) {
      isForkByFactorySource = true;
      upstreamSlug = parsedUpstreamSlug ?? upstreamCanonical;
      if (!hasKey(deployFactory, "source")) {
        inheritedKeys.push("factory.source");
        reasons.push(
          `[factory].source points to "${committedFactorySource}", which does not match this checkout's origin "${originSlug ?? originCanonical}"`,
        );
      }
    }
  }

  // When this checkout is a fork of upstream (mismatched committed factory.source),
  // also check inherited tracker/notification keys even if deployment overrode
  // factory.source alone. Linear-only keys (`team`, `project`) are ignored if
  // deployment switched `[source].kind` away from `"linear"`, and `source.repo`
  // is checked only when this checkout is a fork (a maintainer's own repo may
  // intentionally point `source.repo` at a separate issues tracker repository).
  if (isForkByFactorySource) {
    const effectiveSourceKind =
      asNonEmptyString(deploySource?.kind) ?? asNonEmptyString(repoSource?.kind) ?? "linear";
    if (effectiveSourceKind === "github-issues") {
      const committedSourceRepo = asNonEmptyString(repoSource?.repo);
      if (
        committedSourceRepo !== undefined &&
        !hasKey(deploySource, "repo") &&
        originSlug !== undefined &&
        committedSourceRepo.toLowerCase() !== originSlug
      ) {
        upstreamSlug ??= committedSourceRepo.toLowerCase();
        inheritedKeys.push("source.repo");
        reasons.push(
          `[source].repo points to "${committedSourceRepo}", which does not match this checkout's origin "${originSlug}"`,
        );
      }
    }
    if (effectiveSourceKind === "linear") {
      const committedTeam = asNonEmptyString(repoSource?.team);
      if (committedTeam !== undefined && !hasKey(deploySource, "team")) {
        inheritedKeys.push("source.team");
        reasons.push(`[source].team = "${committedTeam}" appears inherited from upstream`);
      }
      const committedProject = asNonEmptyString(repoSource?.project);
      if (committedProject !== undefined && !hasKey(deploySource, "project")) {
        inheritedKeys.push("source.project");
        reasons.push(`[source].project = "${committedProject}" appears inherited from upstream`);
      }
    }
    const committedNotify = asNonEmptyString(repoReview?.notify_assignee);
    if (committedNotify !== undefined && !hasKey(deployReview, "notify_assignee")) {
      inheritedKeys.push("review.notify_assignee");
      reasons.push(
        `[review].notify_assignee = "${committedNotify}" appears inherited from upstream`,
      );
    }
  }

  if (reasons.length === 0) return { safe: true };

  return {
    safe: false,
    reasons,
    inheritedKeys,
    ...(originSlug === undefined ? {} : { originSlug }),
    ...(upstreamSlug === undefined ? {} : { upstreamSlug }),
  };
}

/** Build a clear, actionable refusal message when fork safety triggers. */
export function formatForkSafetyError(
  result: Extract<ForkSafetyResult, { safe: false }>,
  deploymentPath: string,
): string {
  const keys = new Set(result.inheritedKeys);
  const slug = result.originSlug;
  const snippetLines: string[] = [];

  if (keys.has("factory.source")) {
    const sourceVal = slug !== undefined ? `https://github.com/${slug}.git` : "<your-repo-url>";
    snippetLines.push("[factory]", `source = ${JSON.stringify(sourceVal)}`, "");
  }
  if (keys.has("source.team") || keys.has("source.project")) {
    snippetLines.push("[source]");
    if (keys.has("source.team")) snippetLines.push('team = "<your-linear-team>"');
    if (keys.has("source.project")) snippetLines.push('project = "<your-linear-project>"');
    snippetLines.push('# (or set kind = "github-issues" to use GitHub Issues instead)', "");
  } else if (keys.has("source.repo")) {
    snippetLines.push("[source]", 'kind = "github-issues"');
    if (slug !== undefined) snippetLines.push(`repo = ${JSON.stringify(slug)}`);
    snippetLines.push("");
  }
  if (keys.has("review.notify_assignee")) {
    snippetLines.push("[review]", 'notify_assignee = "<your-github-handle>"', "");
  }

  const lines = [
    "refusing to run: committed ghostrail.toml appears to contain upstream deployment settings from another repository:",
    ...result.reasons.map((r) => `  - ${r}`),
    "",
    "To configure this fork without modifying ghostrail.toml, save your local overrides to:",
    `  ${deploymentPath}`,
    "",
    ...(snippetLines.length > 0
      ? ["Example override:", ...snippetLines.map((line) => (line.length > 0 ? `  ${line}` : ""))]
      : []),
    "Then run `ghostrail config --effective` to verify the merged configuration.",
  ];
  return lines.join("\n");
}

/** Generate a starter per-repo deployment TOML for a fork pointed at its own GitHub Issues. */
export function renderForkDeploymentToml(options: {
  originUrl: string;
  originSlug?: string;
}): string {
  const lines = [
    "# Local per-repo deployment overrides (never committed to git).",
    "# Layered above the repository's committed ghostrail.toml.",
    "",
    "[factory]",
    `source = ${JSON.stringify(options.originUrl)}`,
    "",
    "[source]",
    'kind = "github-issues"',
    ...(options.originSlug === undefined ? [] : [`repo = ${JSON.stringify(options.originSlug)}`]),
    "",
  ];
  return lines.join("\n");
}

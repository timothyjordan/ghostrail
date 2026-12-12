import type { Backend, Workspace } from "../backend/types.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

export interface PathGuardRules {
  /** When non-empty, every staged path must match at least one glob pattern. */
  allowedPaths?: readonly string[];
  /** No staged path may match any glob pattern in this list. */
  forbiddenPaths?: readonly string[];
  /**
   * Optional commit SHA or ref representing the workspace HEAD before the agent
   * ran (used by `respond` so agent-made `git commit`s cannot bypass checks).
   */
  baseRef?: string;
  /**
   * Optional base branch name (used by `GitHubPublisher` to compute
   * `merge-base` against `origin/<baseBranch>` or `<baseBranch>` so agent-made
   * `git commit`s cannot bypass checks).
   */
  baseBranch?: string;
  /**
   * Optional commit SHA or ref representing the merged base tip during a
   * merge-conflict pass (e.g. `MERGE_HEAD` or `origin/<baseBranch>`). When set,
   * the staged index is diffed against `mergeTargetRef` instead of `HEAD` so
   * base-branch files brought in verbatim by the merge are not flagged, while
   * any branch or agent edits to forbidden/unallowed paths are still caught.
   */
  mergeTargetRef?: string;
}

export interface PathGuardViolation {
  /** Staged paths that failed to match any `allowed_paths` pattern. */
  notAllowed: string[];
  /** Staged paths that matched at least one `forbidden_paths` pattern. */
  forbidden: string[];
}

/** Thrown when staged changes violate `[output].allowed_paths` or `[output].forbidden_paths`. */
export class PathGuardrailError extends Error {
  readonly notAllowed: readonly string[];
  readonly forbidden: readonly string[];

  constructor(violation: PathGuardViolation) {
    const parts: string[] = [];
    if (violation.notAllowed.length > 0) {
      parts.push(`outside output.allowed_paths: ${violation.notAllowed.join(", ")}`);
    }
    if (violation.forbidden.length > 0) {
      parts.push(`matched output.forbidden_paths: ${violation.forbidden.join(", ")}`);
    }
    super(`refusing to commit staged paths violating path guardrails (${parts.join("; ")})`);
    this.name = "PathGuardrailError";
    this.notAllowed = violation.notAllowed;
    this.forbidden = violation.forbidden;
  }
}

/** Normalize a workspace-relative path or pattern to POSIX forward slashes with no leading `./` or `/`. */
function normalizeRelPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^(?:\.\/|\/)+/, "");
}

/**
 * Expand top-level `{a,b,c}` brace groups into individual patterns.
 * Nested or unmatched braces are left literal rather than throwing.
 */
function expandBraces(pattern: string): string[] {
  let depth = 0;
  let open = -1;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) open = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && open !== -1) {
        const inner = pattern.slice(open + 1, i);
        const prefix = pattern.slice(0, open);
        const suffix = pattern.slice(i + 1);
        // Split inner on top-level commas only
        const alts: string[] = [];
        let altStart = 0;
        let innerDepth = 0;
        for (let j = 0; j < inner.length; j++) {
          const c = inner[j];
          if (c === "\\") {
            j += 1;
            continue;
          }
          if (c === "{") innerDepth += 1;
          else if (c === "}" && innerDepth > 0) innerDepth -= 1;
          else if (c === "," && innerDepth === 0) {
            alts.push(inner.slice(altStart, j));
            altStart = j + 1;
          }
        }
        alts.push(inner.slice(altStart));
        if (alts.length === 1) return [pattern];
        const expanded: string[] = [];
        for (const alt of alts) {
          for (const tail of expandBraces(suffix)) {
            expanded.push(...expandBraces(`${prefix}${alt}${tail}`));
          }
        }
        return expanded;
      }
    }
  }
  return [pattern];
}

function escapeRegexChar(ch: string): string {
  return /[.+^$|()\\[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

/** Compile one brace-free POSIX glob pattern to a RegExp anchored on the full path. */
function compileSingleGlob(pattern: string): RegExp {
  const raw = normalizeRelPath(pattern);
  const trailingSlash = raw.endsWith("/");
  const p = trailingSlash ? raw.replace(/\/+$/, "") : raw;
  if (p.length === 0) return /^$/;
  const hasGlobMeta = /[*?[\]]/.test(p);

  let regex = "^";
  let i = 0;
  while (i < p.length) {
    const ch = p[i] as string;
    if (ch === "*") {
      if (p[i + 1] === "*") {
        // Consume consecutive `*`
        while (p[i + 1] === "*") i += 1;
        if (p[i + 1] === "/") {
          // `**/` matches zero or more leading/intermediate directory segments
          regex += "(?:.*/)?";
          i += 2;
          continue;
        }
        // Trailing or standalone `**` matches anything including `/`
        regex += ".*";
        i += 1;
        continue;
      }
      regex += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "[") {
      const close = p.indexOf("]", i + 1);
      if (close !== -1) {
        let body = p.slice(i + 1, close);
        let negate = false;
        if (body.startsWith("!") || body.startsWith("^")) {
          negate = true;
          body = body.slice(1);
        }
        const escapedBody = body.replaceAll("\\", "\\\\").replaceAll("/", "");
        regex += negate ? `[^/${escapedBody}]` : `[${escapedBody}]`;
        i = close + 1;
        continue;
      }
    }
    regex += escapeRegexChar(ch);
    i += 1;
  }
  if (trailingSlash) {
    // Trailing `/` explicitly denotes a directory prefix (e.g. `.github/` -> `.github/**`).
    // Skip appending an extra `/.*` when the pattern already ends in a `**` segment
    // (e.g. `secrets/**/`), so direct children like `secrets/key.pem` still match.
    if (!/(?:^|\/)\*{2,}$/.test(p)) {
      regex += "/.*";
    }
  } else if (!hasGlobMeta) {
    // Plain path with no glob characters matches either that exact file or any
    // file nested inside it as a directory (e.g. `.github` -> `.github/...`),
    // without matching sibling names like `.github2/...`.
    regex += "(?:/.*)?";
  }
  regex += "$";
  return new RegExp(regex);
}

/**
 * True when workspace-relative `filePath` matches POSIX glob `pattern`.
 * Supports `*`, `**`, `?`, `[abc]`/`[!abc]`, `{a,b}` brace groups, and
 * directory prefixes (plain path or trailing `/`).
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  return expandBraces(pattern).some((p) => compileSingleGlob(p).test(filePath));
}

/**
 * Validate a glob pattern at config load time, returning an error message when
 * the pattern is empty or fails to compile (for example an inverted character
 * range like `[z-a]*`), or `undefined` when valid.
 */
export function validateGlobPattern(pattern: string): string | undefined {
  if (pattern.includes("\0")) return "must not contain NUL bytes";
  const expanded = expandBraces(pattern);
  for (const part of expanded) {
    const normalized = normalizeRelPath(part).replace(/\/+$/, "");
    if (normalized.length === 0) {
      return `invalid empty glob pattern ${JSON.stringify(pattern)}`;
    }
    try {
      compileSingleGlob(part);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return `invalid glob pattern ${JSON.stringify(pattern)}: ${detail}`;
    }
  }
  return undefined;
}

/** True when `rules` has at least one `allowedPaths` or `forbiddenPaths` pattern. */
export function hasPathGuardRules(rules?: PathGuardRules): boolean {
  if (rules === undefined) return false;
  return (
    (rules.allowedPaths !== undefined && rules.allowedPaths.length > 0) ||
    (rules.forbiddenPaths !== undefined && rules.forbiddenPaths.length > 0)
  );
}

/** Evaluate staged workspace-relative paths against `allowedPaths` and `forbiddenPaths`. */
export function checkStagedPaths(
  stagedPaths: readonly string[],
  rules: PathGuardRules,
): PathGuardViolation {
  const allowed = rules.allowedPaths ?? [];
  const forbidden = rules.forbiddenPaths ?? [];
  const notAllowed: string[] = [];
  const matchedForbidden: string[] = [];

  for (const filePath of stagedPaths) {
    if (filePath.length === 0) continue;
    if (allowed.length > 0 && !allowed.some((pattern) => matchesGlob(filePath, pattern))) {
      notAllowed.push(filePath);
    }
    if (forbidden.length > 0 && forbidden.some((pattern) => matchesGlob(filePath, pattern))) {
      matchedForbidden.push(filePath);
    }
  }

  return { notAllowed, forbidden: matchedForbidden };
}

/** Parse staged file paths from `git diff -z --cached --name-only` (or newline-separated fallback). */
export function parseStagedPathsOutput(stdout: string): string[] {
  if (stdout.length === 0) return [];
  if (stdout.includes("\0")) {
    return stdout.split("\0").filter((p) => p.length > 0);
  }
  return stdout
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface CapturePreAgentHeadOptions {
  /**
   * Remote PR head commit SHA reported by the host (`OpenPr.headRefOid`).
   * Anchors respond/green-gate checks to the remote PR tip so unpushed commits
   * left behind on a shared local branch from a prior failed pass are still
   * verified, while commits already on the remote PR are not re-flagged.
   */
  remoteHeadOid?: string;
  /**
   * When true (respond and green-gate passes), prefer `remoteHeadOid` or
   * `refs/remotes/origin/<workspace.branch>` over local `HEAD`.
   */
  preferRemoteBranch?: boolean;
}

/**
 * Capture the baseline commit SHA before an agent runs, returning `undefined`
 * when no path guardrails are configured or no valid commit SHA can be
 * resolved. Shared across the run, respond, green-gate, and merge-conflict
 * passes so pre-agent anchoring stays uniform.
 */
export async function capturePreAgentHead(
  backend: Backend,
  workspace: Workspace,
  rules?: PathGuardRules,
  options?: CapturePreAgentHeadOptions,
): Promise<string | undefined> {
  if (!hasPathGuardRules(rules)) return undefined;
  if (options?.preferRemoteBranch === true) {
    const remoteOid = options.remoteHeadOid?.trim();
    if (remoteOid !== undefined && HEX_SHA_RE.test(remoteOid)) {
      const verified = await backend.exec(
        workspace,
        ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", `${remoteOid}^{commit}`],
        { forwardEnv: false },
      );
      const verifiedSha = verified.stdout.trim();
      if (verified.exitCode === 0 && HEX_SHA_RE.test(verifiedSha)) {
        return verifiedSha;
      }
    }
    const remoteRef = await backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", `refs/remotes/origin/${workspace.branch}`],
      { forwardEnv: false },
    );
    const remoteSha = remoteRef.stdout.trim();
    if (remoteRef.exitCode === 0 && HEX_SHA_RE.test(remoteSha)) {
      return remoteSha;
    }
  }
  const head = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", "HEAD"],
    {
      forwardEnv: false,
    },
  );
  const sha = head.stdout.trim();
  return head.exitCode === 0 && HEX_SHA_RE.test(sha) ? sha : undefined;
}

/**
 * Resolve the base commit SHA to compare `HEAD` against for detecting any
 * commits the agent made directly via `git commit` inside the workspace.
 */
async function resolveCompareBase(
  backend: Backend,
  workspace: Workspace,
  rules: PathGuardRules,
): Promise<string | undefined> {
  if (rules.baseRef !== undefined && HEX_SHA_RE.test(rules.baseRef.trim())) {
    return rules.baseRef.trim();
  }
  if (rules.baseBranch !== undefined && rules.baseBranch.length > 0) {
    for (const candidate of [`origin/${rules.baseBranch}`, rules.baseBranch]) {
      const mb = await backend.exec(
        workspace,
        ["git", ...GIT_NO_HOOKS, "merge-base", "--", candidate, "HEAD"],
        { forwardEnv: false },
      );
      const sha = mb.stdout.trim();
      if (mb.exitCode === 0 && HEX_SHA_RE.test(sha)) {
        return sha;
      }
    }
  }
  return undefined;
}

/**
 * Inspect staged changes (`git diff -z --no-renames --cached --name-only`) and
 * any commits made in the workspace since `baseRef` / `merge-base(baseBranch, HEAD)`,
 * throwing {@link PathGuardrailError} if any touched file violates `rules`.
 * `--no-renames` ensures renames out of a forbidden or unallowed tree still
 * report the source path. No-ops without running git when `rules` defines
 * neither allow nor forbid globs.
 */
export async function assertStagedPathsAllowed(
  backend: Backend,
  workspace: Workspace,
  rules?: PathGuardRules,
): Promise<void> {
  if (!hasPathGuardRules(rules) || rules === undefined) return;
  const expectedRef = `refs/heads/${workspace.branch}`;
  const headRef = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "symbolic-ref", "-q", "HEAD"],
    { forwardEnv: false },
  );
  const actualRef = headRef.stdout.trim();
  if (headRef.exitCode !== 0 || actualRef !== expectedRef) {
    throw new Error(
      `refusing to commit: workspace HEAD is ${actualRef.length > 0 ? JSON.stringify(actualRef) : "detached"} instead of expected branch ${JSON.stringify(expectedRef)}`,
    );
  }
  const mergeTarget = rules.mergeTargetRef?.trim();
  const stagedDiffArgs =
    mergeTarget !== undefined && mergeTarget.length > 0
      ? [
          "git",
          ...GIT_NO_HOOKS,
          "diff",
          "-z",
          "--no-renames",
          "--cached",
          "--name-only",
          mergeTarget,
        ]
      : ["git", ...GIT_NO_HOOKS, "diff", "-z", "--no-renames", "--cached", "--name-only"];
  const diff = await backend.exec(workspace, stagedDiffArgs, { forwardEnv: false });
  if (diff.exitCode !== 0) {
    throw new Error(
      `${stagedDiffArgs.join(" ")} failed: ${diff.stderr.trim() || diff.stdout.trim()}`,
    );
  }
  const touchedPaths = new Set(parseStagedPathsOutput(diff.stdout));

  if (mergeTarget !== undefined && mergeTarget.length > 0) {
    // Only compare HEAD against mergeTarget if the agent moved HEAD itself
    // via `git commit`; otherwise HEAD is still the pre-merge branch tip.
    const preAgentHead = rules.baseRef?.trim();
    if (preAgentHead === undefined || !HEX_SHA_RE.test(preAgentHead)) {
      throw new Error(
        "refusing to commit: path guardrails are enabled, but no valid pre-agent HEAD commit was available to verify merge changes",
      );
    }
    const currentHead = await backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "rev-parse", "--verify", "HEAD"],
      { forwardEnv: false },
    );
    const headSha = currentHead.stdout.trim();
    if (currentHead.exitCode !== 0 || !HEX_SHA_RE.test(headSha)) {
      throw new Error(
        `refusing to commit: path guardrails could not resolve HEAD: ${currentHead.stderr.trim() || currentHead.stdout.trim()}`,
      );
    }
    if (headSha !== preAgentHead) {
      const committedDiff = await backend.exec(
        workspace,
        ["git", ...GIT_NO_HOOKS, "diff", "-z", "--no-renames", "--name-only", mergeTarget, "HEAD"],
        { forwardEnv: false },
      );
      if (committedDiff.exitCode !== 0) {
        throw new Error(
          `git diff -z --no-renames --name-only ${mergeTarget} HEAD failed: ${committedDiff.stderr.trim() || committedDiff.stdout.trim()}`,
        );
      }
      for (const p of parseStagedPathsOutput(committedDiff.stdout)) {
        touchedPaths.add(p);
      }
    }
  } else {
    const compareBase = await resolveCompareBase(backend, workspace, rules);
    if (compareBase === undefined) {
      throw new Error(
        "refusing to commit: path guardrails are enabled, but could not resolve a base commit to verify committed changes",
      );
    }
    const committedDiff = await backend.exec(
      workspace,
      ["git", ...GIT_NO_HOOKS, "diff", "-z", "--no-renames", "--name-only", compareBase, "HEAD"],
      { forwardEnv: false },
    );
    if (committedDiff.exitCode !== 0) {
      throw new Error(
        `git diff -z --no-renames --name-only ${compareBase} HEAD failed: ${committedDiff.stderr.trim() || committedDiff.stdout.trim()}`,
      );
    }
    for (const p of parseStagedPathsOutput(committedDiff.stdout)) {
      touchedPaths.add(p);
    }
  }

  const violation = checkStagedPaths([...touchedPaths], rules);
  if (violation.notAllowed.length > 0 || violation.forbidden.length > 0) {
    throw new PathGuardrailError(violation);
  }
}

import type { Backend, Workspace } from "../backend/types.js";

const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

export interface PathGuardRules {
  /** When non-empty, every staged path must match at least one glob pattern. */
  allowedPaths?: readonly string[];
  /** No staged path may match any glob pattern in this list. */
  forbiddenPaths?: readonly string[];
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

/** Normalize a workspace-relative path or pattern to POSIX forward slashes with no leading `./`. */
function normalizeRelPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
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
  const p = normalizeRelPath(pattern);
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
  regex += "$";
  return new RegExp(regex);
}

/**
 * True when workspace-relative `filePath` matches POSIX glob `pattern`.
 * Supports `*`, `**`, `?`, `[abc]`/`[!abc]`, and `{a,b}` brace groups.
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalizedPath = normalizeRelPath(filePath);
  return expandBraces(pattern).some((p) => compileSingleGlob(p).test(normalizedPath));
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

  for (const rawPath of stagedPaths) {
    const filePath = normalizeRelPath(rawPath);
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
  const parts = stdout.includes("\0") ? stdout.split("\0") : stdout.split(/\r?\n/);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/**
 * Inspect `git diff --cached --name-only` inside `workspace` and throw
 * {@link PathGuardrailError} if any staged file violates `rules`.
 * No-ops without running git when `rules` defines neither allow nor forbid globs.
 */
export async function assertStagedPathsAllowed(
  backend: Backend,
  workspace: Workspace,
  rules?: PathGuardRules,
): Promise<void> {
  if (!hasPathGuardRules(rules) || rules === undefined) return;
  const diff = await backend.exec(
    workspace,
    ["git", ...GIT_NO_HOOKS, "diff", "-z", "--cached", "--name-only"],
    { forwardEnv: false },
  );
  if (diff.exitCode !== 0) {
    throw new Error(
      `git diff -z --cached --name-only failed: ${diff.stderr.trim() || diff.stdout.trim()}`,
    );
  }
  const stagedPaths = parseStagedPathsOutput(diff.stdout);
  const violation = checkStagedPaths(stagedPaths, rules);
  if (violation.notAllowed.length > 0 || violation.forbidden.length > 0) {
    throw new PathGuardrailError(violation);
  }
}

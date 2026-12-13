import type { SourceKind } from "../config/schema.js";
import type { Logger, Source } from "../loop/ports.js";
import { GHOSTRAIL_MARKER, type GitHost, type PrComment } from "../publish/githost.js";

const BOT_MARKERS = [
  GHOSTRAIL_MARKER,
  "<!-- research-bot -->",
  "<!-- roborev-pr-comment -->",
  "## roborev",
] as const;

const TRACKER_ID_RE = /^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/;
const LINEAR_UPPER_ID_RE = /^[A-Z][A-Z0-9]*-[1-9]\d*$/;
const GITHUB_ID_RE = /^GH-[1-9]\d*$/;

const NOT_FOUND_ERROR_PATTERNS = [
  /\bentity not found\b/i,
  /\b(?:issue|pull ?request)\b.*\bnot found\b/i,
  /\bcould not find (?:referenced )?(?:issue|pull ?request)\b/i,
  /\bcould not resolve to an? (?:issue|pull ?request)\b/i,
  /\b(?:http\s*404|status\s*404|404\s+not\s+found)\b/i,
  /\bno\s+(?:issue|pull ?request)\s+found\b/i,
] as const;

export interface GatherCommentsOptions {
  identifier: string;
  sourceKind: SourceKind;
  /** Optional configured tracker team key (e.g. `"TJ"` for Linear) to avoid querying non-tracker slugs. */
  sourceTeam?: string;
  source?: Source;
  host?: GitHost;
  mergePrNumber?: number;
  /** Lowercased author logins to exclude (from `resolveIgnoredAuthors`). */
  ignoredAuthors: readonly string[];
  logger?: Logger;
}

/** Result of gathering human comments, including whether every queried source succeeded. */
export interface GatherCommentsResult {
  comments: string[];
  /**
   * False when at least one queried tracker or PR comment source threw a
   * transient or unexpected error. Definitive "not found" responses count as
   * complete (empty) so deleted issues or non-tracker identifiers never defer
   * forever.
   */
  complete: boolean;
}

/**
 * True when an error from a tracker or forge comment lookup definitively means
 * the referenced issue or PR does not exist (as opposed to a transient network,
 * rate-limit, auth, or 5xx outage).
 */
export function isNotFoundError(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return NOT_FOUND_ERROR_PATTERNS.some((pattern) => pattern.test(detail));
}

function isBotOrIgnoredComment(
  author: string,
  body: string,
  ignoredSet: ReadonlySet<string>,
): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return true;
  const lowerAuthor = author.trim().toLowerCase();
  if (lowerAuthor.endsWith("[bot]")) return true;
  if (ignoredSet.has(lowerAuthor)) return true;
  const lowerBody = trimmed.toLowerCase();
  for (const marker of BOT_MARKERS) {
    if (lowerBody.includes(marker.toLowerCase())) return true;
  }
  return false;
}

function isTrackerIdentifier(
  identifier: string,
  sourceKind: SourceKind,
  sourceTeam?: string,
): boolean {
  if (sourceKind === "github-issues") return GITHUB_ID_RE.test(identifier);
  if (sourceKind === "linear") {
    if (GITHUB_ID_RE.test(identifier)) return false;
    const team = sourceTeam?.trim();
    if (team !== undefined && team.length > 0) {
      const dashIdx = identifier.indexOf("-");
      if (dashIdx <= 0) return false;
      const prefix = identifier.slice(0, dashIdx).toUpperCase();
      const numberPart = identifier.slice(dashIdx + 1);
      return prefix === team.toUpperCase() && /^[1-9]\d*$/.test(numberPart);
    }
    return LINEAR_UPPER_ID_RE.test(identifier);
  }
  return TRACKER_ID_RE.test(identifier);
}

function formatPrComment(comment: PrComment): string {
  const body = comment.body.trim();
  if (comment.path !== undefined) {
    const loc =
      comment.line !== undefined
        ? `${comment.path}:${comment.line}`
        : comment.originalLine !== undefined
          ? `${comment.path}:${comment.originalLine}`
          : comment.path;
    return `[PR inline comment on ${loc} by ${comment.author}]\n${body}`;
  }
  return `[PR comment by ${comment.author}]\n${body}`;
}

/**
 * Gather human review comments from the tracker issue and merged PR, reporting
 * whether every queried source succeeded.
 */
export async function gatherHumanComments(
  options: GatherCommentsOptions,
): Promise<GatherCommentsResult> {
  const ignoredSet = new Set(options.ignoredAuthors.map((a) => a.trim().toLowerCase()));
  const comments: string[] = [];
  let complete = true;

  if (
    options.source !== undefined &&
    isTrackerIdentifier(options.identifier, options.sourceKind, options.sourceTeam)
  ) {
    try {
      const trackerComments = await options.source.listComments({
        id: options.identifier,
        title: options.identifier,
      });
      for (const comment of trackerComments) {
        if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
        comments.push(`[Tracker comment by ${comment.author}]\n${comment.body.trim()}`);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (isNotFoundError(error)) {
        options.logger?.info(
          `learn [${options.identifier}]: tracker issue not found; proceeding without tracker comments (${detail})`,
        );
      } else {
        complete = false;
        options.logger?.warn(
          `learn [${options.identifier}]: could not read tracker comments: ${detail}`,
        );
      }
    }
  }

  if (options.host !== undefined && options.mergePrNumber !== undefined) {
    try {
      const prComments = await options.host.listComments(options.mergePrNumber);
      for (const comment of prComments) {
        if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
        comments.push(formatPrComment(comment));
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (isNotFoundError(error)) {
        options.logger?.info(
          `learn [${options.identifier}]: PR #${options.mergePrNumber} not found; proceeding without PR comments (${detail})`,
        );
      } else {
        complete = false;
        options.logger?.warn(
          `learn [${options.identifier}]: could not read PR #${options.mergePrNumber} comments: ${detail}`,
        );
      }
    }

    if (options.host.listReviewComments !== undefined) {
      try {
        const inlineComments = await options.host.listReviewComments(options.mergePrNumber);
        for (const comment of inlineComments) {
          if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
          comments.push(formatPrComment(comment));
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (isNotFoundError(error)) {
          options.logger?.info(
            `learn [${options.identifier}]: PR #${options.mergePrNumber} inline comments not found; proceeding (${detail})`,
          );
        } else {
          complete = false;
          options.logger?.warn(
            `learn [${options.identifier}]: could not read PR #${options.mergePrNumber} inline comments: ${detail}`,
          );
        }
      }
    }
  }

  return { comments, complete };
}

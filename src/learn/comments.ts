import type { SourceKind } from "../config/schema.js";
import type { Logger, Source } from "../loop/ports.js";
import { GHOSTRAIL_MARKER, type GitHost, type PrComment } from "../publish/githost.js";

const BOT_MARKERS = [
  GHOSTRAIL_MARKER,
  "<!-- research-bot -->",
  "<!-- roborev-pr-comment -->",
  "## roborev",
] as const;

const TRACKER_ID_RE = /^[A-Za-z][A-Za-z0-9]*-[0-9]+$/;
const GITHUB_ID_RE = /^GH-[1-9]\d*$/;

export interface GatherCommentsOptions {
  identifier: string;
  sourceKind: SourceKind;
  source?: Source;
  host?: GitHost;
  mergePrNumber?: number;
  /** Lowercased author logins to exclude (from `resolveIgnoredAuthors`). */
  ignoredAuthors: readonly string[];
  logger?: Logger;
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

function isTrackerIdentifier(identifier: string, sourceKind: SourceKind): boolean {
  if (sourceKind === "github-issues") return GITHUB_ID_RE.test(identifier);
  if (sourceKind === "linear") {
    return TRACKER_ID_RE.test(identifier) && !GITHUB_ID_RE.test(identifier);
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
 * Best-effort gather human review comments from the tracker issue and merged PR.
 * Failures are logged as warnings and never abort the learn candidate.
 */
export async function gatherHumanComments(options: GatherCommentsOptions): Promise<string[]> {
  const ignoredSet = new Set(options.ignoredAuthors.map((a) => a.trim().toLowerCase()));
  const collected: string[] = [];

  if (options.source !== undefined && isTrackerIdentifier(options.identifier, options.sourceKind)) {
    try {
      const comments = await options.source.listComments({
        id: options.identifier,
        title: options.identifier,
      });
      for (const comment of comments) {
        if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
        collected.push(`[Tracker comment by ${comment.author}]\n${comment.body.trim()}`);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      options.logger?.warn(
        `learn [${options.identifier}]: could not read tracker comments: ${detail}`,
      );
    }
  }

  if (options.host !== undefined && options.mergePrNumber !== undefined) {
    try {
      const prComments = await options.host.listComments(options.mergePrNumber);
      for (const comment of prComments) {
        if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
        collected.push(formatPrComment(comment));
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      options.logger?.warn(
        `learn [${options.identifier}]: could not read PR #${options.mergePrNumber} comments: ${detail}`,
      );
    }

    if (options.host.listReviewComments !== undefined) {
      try {
        const inlineComments = await options.host.listReviewComments(options.mergePrNumber);
        for (const comment of inlineComments) {
          if (isBotOrIgnoredComment(comment.author, comment.body, ignoredSet)) continue;
          collected.push(formatPrComment(comment));
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        options.logger?.warn(
          `learn [${options.identifier}]: could not read PR #${options.mergePrNumber} inline comments: ${detail}`,
        );
      }
    }
  }

  return collected;
}

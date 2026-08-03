import type { PrComment } from "../publish/githost.js";

export interface SelectOptions {
  /** Author logins that are the bot itself; their comments are always ignored. */
  selfLogins: readonly string[];
  /** Only comments strictly after this ISO-8601 timestamp count as new. */
  since?: string;
  /** Marker identifying ghostrail-authored comments, which are ignored. */
  marker: string;
}

/**
 * Select the human comments the respond pass should act on: authored by someone
 * other than the bot (case-insensitive login match), not carrying the ghostrail
 * marker, and, when a `since` watermark is given, created strictly after it.
 * Order is preserved.
 */
export function selectNewComments(
  comments: readonly PrComment[],
  options: SelectOptions,
): PrComment[] {
  const self = new Set(options.selfLogins.map((login) => login.toLowerCase()));
  return comments.filter((comment) => {
    if (self.has(comment.author.toLowerCase())) return false;
    if (comment.body.includes(options.marker)) return false;
    if (options.since !== undefined && comment.createdAt <= options.since) return false;
    return true;
  });
}

/**
 * The latest `createdAt` across the comments (lexicographic max, valid for
 * ISO-8601), or undefined when there are none. Used as the next watermark.
 */
export function latestTimestamp(comments: readonly PrComment[]): string | undefined {
  let latest: string | undefined;
  for (const comment of comments) {
    if (latest === undefined || comment.createdAt > latest) latest = comment.createdAt;
  }
  return latest;
}

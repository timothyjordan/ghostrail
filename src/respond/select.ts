import type { PrComment } from "../publish/githost.js";

/** GitHub author associations trusted to trigger respond passes and merge commands. */
export const TRUSTED_AUTHOR_ASSOCIATIONS: ReadonlySet<string> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

export interface SelectOptions {
  /** Author logins that are the bot itself; their comments are always ignored. */
  selfLogins: readonly string[];
  /** Only comments strictly after this ISO-8601 timestamp count as new. */
  since?: string;
  /** Marker identifying ghostrail-authored comments, which are ignored. */
  marker: string;
  /** GitHub author associations allowed to trigger actions. Defaults to TRUSTED_AUTHOR_ASSOCIATIONS. */
  allowedAssociations?: readonly string[];
  /** Author logins explicitly allowed regardless of authorAssociation (case-insensitive). */
  allowedAuthors?: readonly string[];
}

/**
 * Select the human comments the respond pass should act on: authored by someone
 * other than the bot (case-insensitive login match), not carrying the ghostrail
 * marker, from a trusted author association (when `authorAssociation` is present
 * and the author is not explicitly allowlisted), and, when a `since` watermark
 * is given, created strictly after it. Order is preserved.
 */
export function selectNewComments(
  comments: readonly PrComment[],
  options: SelectOptions,
): PrComment[] {
  const self = new Set(options.selfLogins.map((login) => login.toLowerCase()));
  const allowedAssociations =
    options.allowedAssociations === undefined
      ? TRUSTED_AUTHOR_ASSOCIATIONS
      : new Set(options.allowedAssociations.map((assoc) => assoc.toUpperCase()));
  const allowedAuthors = new Set(
    (options.allowedAuthors ?? []).map((author) => author.toLowerCase()),
  );
  return comments.filter((comment) => {
    const login = comment.author.toLowerCase();
    const authorId = comment.authorId?.toLowerCase();
    if (self.has(login) || (authorId !== undefined && self.has(authorId))) return false;
    if (comment.body.includes(options.marker)) return false;
    if (options.since !== undefined && comment.createdAt <= options.since) return false;
    if (comment.authorAssociation !== undefined) {
      const assoc = comment.authorAssociation.toUpperCase();
      if (
        !allowedAssociations.has(assoc) &&
        !allowedAuthors.has(login) &&
        (authorId === undefined || !allowedAuthors.has(authorId))
      ) {
        return false;
      }
    }
    return true;
  });
}

/**
 * The phrase a human types in a PR or tracker comment to ask the factory to
 * resolve that PR's conflicts with the base branch and merge it. A plain
 * phrase rather than an `@mention` or a `/command`: ghostrail posts through a
 * personal or app token, not a mentionable bot identity, and the comment may
 * come from a GitHub PR or a Linear issue, so the trigger has to read the
 * same in both.
 */
export const MERGE_COMMAND_PHRASE = "resolve conflicts and merge";

/**
 * True when `body` asks the factory to resolve conflicts and merge: a
 * case-insensitive substring match, so the phrase can appear anywhere in a
 * longer comment.
 */
export function isMergeCommand(body: string): boolean {
  return body.toLowerCase().includes(MERGE_COMMAND_PHRASE);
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

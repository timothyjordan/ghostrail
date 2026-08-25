import type { SourceKind } from "../config/schema.js";

/**
 * Comment authors the respond pass ignores by default, per source kind.
 *
 * A Linear-backed factory always has the Linear GitHub integration posting a
 * linkback comment on every PR it opens, and that comment's body is the
 * issue's own description. Without this it reads as fresh human feedback and
 * the agent is handed the issue description as a review, once per open PR, on
 * the first respond pass. Nothing about that is opt-in, so neither is the
 * default (see specs/respond-comment-filtering.spec.md).
 */
export const BUILT_IN_IGNORED_AUTHORS: Partial<Record<SourceKind, readonly string[]>> = {
  linear: ["linear"],
};

/** Split a comma-separated author list: trimmed, empties dropped. */
export function parseAuthorList(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(",")
    .map((author) => author.trim())
    .filter((author) => author.length > 0);
}

export interface IgnoredAuthorsInput {
  /** The configured source kind, which decides the built-in defaults. */
  sourceKind?: SourceKind;
  /** `[respond].ignore_authors` from the config. */
  configured?: readonly string[];
  /** Raw `GHOSTRAIL_SELF_LOGINS` value, comma-separated. */
  env?: string;
}

/**
 * The author logins the respond pass ignores: the union of the source kind's
 * built-in defaults, `[respond].ignore_authors`, and `GHOSTRAIL_SELF_LOGINS`,
 * in that order.
 *
 * Union rather than override, so no source can un-ignore what another added.
 * The one entry that matters most (`linear`) is the one nobody should have to
 * know about, and a comment that is a copy of the issue description is never
 * the review feedback the pass exists to act on.
 *
 * Entries are trimmed, lowercased, and deduped, preserving first-seen order.
 * `selectNewComments` already matches case-insensitively; lowercasing here is
 * what makes the dedupe agree with that match.
 */
export function resolveIgnoredAuthors(input: IgnoredAuthorsInput): string[] {
  const builtIn =
    input.sourceKind === undefined ? [] : (BUILT_IN_IGNORED_AUTHORS[input.sourceKind] ?? []);
  const seen = new Set<string>();
  const authors: string[] = [];
  for (const raw of [...builtIn, ...(input.configured ?? []), ...parseAuthorList(input.env)]) {
    const author = raw.trim().toLowerCase();
    if (author.length === 0 || seen.has(author)) continue;
    seen.add(author);
    authors.push(author);
  }
  return authors;
}

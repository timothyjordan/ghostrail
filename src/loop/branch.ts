/**
 * Turn a title into a short, git-safe slug: lowercase, non-alphanumeric runs
 * collapsed to single hyphens, leading/trailing hyphens trimmed, and truncated
 * to `maxLength` characters (trimming a trailing hyphen left by truncation).
 * An empty or all-punctuation title yields "".
 */
export function slugify(title: string, maxLength = 40): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLength).replace(/-+$/g, "");
}

/**
 * Build the working branch for an item: `<prefix>/<id>-<slug(title)>`, with the
 * id lowercased. When the title slugs to nothing, the branch is
 * `<prefix>/<id>` with no trailing hyphen.
 *
 * `cycle` tags a recurring item's current cycle onto the end. Every attempt at
 * one cycle shares a branch, so a run that failed after pushing still recovers
 * through the publisher's force-push path, while the next cycle gets a branch
 * of its own instead of colliding with the PR the previous cycle left open
 * (TJ-1689). A non-recurring item passes no cycle and keeps the name it has
 * always had.
 */
export function branchName(prefix: string, id: string, title: string, cycle?: string): string {
  const base = `${prefix}/${id.toLowerCase()}`;
  const slug = slugify(title);
  const named = slug === "" ? base : `${base}-${slug}`;
  const tagged = cycle === undefined || cycle === "" ? named : `${named}-${cycle}`;
  // Never end on a hyphen, the same guarantee `slugify` gives the title
  // segment. The cycle segment used to be appended verbatim, so a cycle that
  // was or ended in a hyphen left one dangling (TJ-1689).
  return tagged.replace(/-+$/g, "");
}

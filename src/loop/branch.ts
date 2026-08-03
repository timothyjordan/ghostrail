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
 */
export function branchName(prefix: string, id: string, title: string): string {
  const base = `${prefix}/${id.toLowerCase()}`;
  const slug = slugify(title);
  return slug === "" ? base : `${base}-${slug}`;
}

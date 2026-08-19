import type { WorkItem } from "../loop/ports.js";

/**
 * Rendered in place of `{{description}}` when the item has none. The agent has
 * no network tools and so can never open the item's url: saying the body is
 * missing is honest, where leaving a blank would read as an issue that says
 * nothing at all.
 */
export const NO_DESCRIPTION = "(no description on the tracker item)";

/**
 * Render a prompt template for an item by replacing the placeholders
 * `{{id}}`, `{{title}}`, `{{url}}`, and `{{description}}` with the item's fields
 * (every occurrence). A missing `url` renders as an empty string, a missing
 * `description` as {@link NO_DESCRIPTION}. Unknown `{{...}}` placeholders are
 * left untouched.
 */
export function renderPrompt(template: string, item: WorkItem): string {
  // A blank description counts as absent. The Linear parser already drops
  // blanks, but renderPrompt is reachable from any source adapter, and an
  // empty `### Description` section is exactly the misleading output the
  // fallback exists to prevent.
  const description = item.description?.trim();
  const values: Record<string, string> = {
    id: item.id,
    title: item.title,
    url: item.url ?? "",
    description:
      description === undefined || description.length === 0 ? NO_DESCRIPTION : description,
  };
  return template.replace(
    /\{\{(id|title|url|description)\}\}/g,
    (_match, key: string) => values[key] ?? "",
  );
}

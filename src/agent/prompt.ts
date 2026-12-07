import type { RetryContext, WorkItem } from "../loop/ports.js";
import { renderRetryContext } from "../loop/retry-context.js";

/**
 * Rendered in place of `{{description}}` when the item has none. The agent has
 * no network tools and so can never open the item's url: saying the body is
 * missing is honest, where leaving a blank would read as an issue that says
 * nothing at all.
 */
export const NO_DESCRIPTION = "(no description on the tracker item)";

/**
 * Render a prompt template for an item by replacing the placeholders
 * `{{id}}`, `{{title}}`, `{{url}}`, `{{description}}`, and `{{retry_context}}`
 * with the item's fields (every occurrence). A missing `url` renders as an
 * empty string, a missing `description` as {@link NO_DESCRIPTION}. Unknown
 * `{{...}}` placeholders are left untouched.
 *
 * When `retryContext` is provided:
 * - If the template contains `{{retry_context}}`, each occurrence is replaced
 *   with the rendered prior-attempt failure context.
 * - Otherwise, the rendered retry context is appended to the prompt so existing
 *   prompt templates still receive prior failure details on retries.
 *
 * When `retryContext` is absent (first attempt), `{{retry_context}}` renders as
 * an empty string and templates without it are returned unchanged.
 */
export function renderPrompt(
  template: string,
  item: WorkItem,
  retryContext?: RetryContext,
): string {
  // A blank description counts as absent. The Linear parser already drops
  // blanks, but renderPrompt is reachable from any source adapter, and an
  // empty `### Description` section is exactly the misleading output the
  // fallback exists to prevent.
  const description = item.description?.trim();
  const retryText = retryContext === undefined ? "" : renderRetryContext(retryContext).trimEnd();
  const hasRetryPlaceholder = template.includes("{{retry_context}}");
  const values: Record<string, string> = {
    id: item.id,
    title: item.title,
    url: item.url ?? "",
    description:
      description === undefined || description.length === 0 ? NO_DESCRIPTION : description,
    retry_context: retryText,
  };
  const rendered = template.replace(
    /\{\{(id|title|url|description|retry_context)\}\}/g,
    (_match, key: string) => values[key] ?? "",
  );
  if (retryContext !== undefined && !hasRetryPlaceholder) {
    return `${rendered}\n\n${retryText}`;
  }
  return rendered;
}

import type { WorkItem } from "../loop/ports.js";

/**
 * Render a prompt template for an item by replacing the placeholders
 * `{{id}}`, `{{title}}`, and `{{url}}` with the item's fields (every occurrence).
 * A missing `url` renders as an empty string. Unknown `{{...}}` placeholders are
 * left untouched.
 */
export function renderPrompt(template: string, item: WorkItem): string {
  const values: Record<string, string> = {
    id: item.id,
    title: item.title,
    url: item.url ?? "",
  };
  return template.replace(/\{\{(id|title|url)\}\}/g, (_match, key: string) => values[key] ?? "");
}

import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { Comment, Logger, Source, WorkItem } from "./ports.js";

/** Where the run and triage passes drop an item's comment thread for the agent to read. */
export const COMMENTS_PATH = ".ghostrail/comments.md";

/**
 * Render an item's comment thread, oldest first, as one markdown document. Not
 * filtered: the bot's own past question sits next to the human's answer, and
 * seeing both together is the whole point of writing this file.
 */
export function renderComments(comments: readonly Comment[]): string {
  const blocks = comments.map((c) => `> from @${c.author} at ${c.createdAt}\n\n${c.body.trim()}`);
  return `# Comment thread on this issue\n\n${blocks.join("\n\n---\n\n")}\n`;
}

/**
 * Write the item's comment thread into the workspace, so an agent resuming
 * after a `blocked` hand-off sees its own past question next to the human's
 * answer. Best-effort, same as `listTrackerComments` in `src/respond/respond.ts`:
 * a lookup failure is logged and treated as no comments, never as a reason to
 * fail the item. Writes nothing when there are no comments, so an item's first
 * run, before anyone has commented, behaves exactly as before this existed.
 */
export async function writeCommentThread(
  source: Source,
  backend: Backend,
  workspace: Workspace,
  item: WorkItem,
  logger: Logger,
): Promise<void> {
  let comments: Comment[];
  try {
    comments = await source.listComments(item);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`${item.id}: could not read comments: ${message}`);
    return;
  }
  if (comments.length === 0) return;
  await writeWorkspaceFile(backend, workspace, COMMENTS_PATH, renderComments(comments));
}

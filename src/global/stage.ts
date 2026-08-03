import { writeWorkspaceFile } from "../backend/fs.js";
import type { Backend, Workspace } from "../backend/types.js";
import type { Logger } from "../loop/ports.js";
import { type GlobalStore, artifactFileName } from "./store.js";

/** Where staged global artifacts land in a run's workspace. */
export const STAGED_ARTIFACTS_DIR = ".ghostrail/artifacts";

/**
 * Copy the named global artifacts into the run's workspace under
 * `.ghostrail/artifacts/<name>.md`, so the agent (which only reads files) can
 * use shared references like writing guidelines. Missing artifacts are warned
 * about and skipped. Returns the names actually staged.
 */
export async function stageArtifacts(
  backend: Backend,
  workspace: Workspace,
  store: GlobalStore,
  names: readonly string[],
  logger?: Logger,
): Promise<string[]> {
  const staged: string[] = [];
  for (const name of names) {
    const content = await store.readArtifact(name);
    if (content === undefined) {
      logger?.warn(`artifact not found in global store: ${name}`);
      continue;
    }
    await writeWorkspaceFile(
      backend,
      workspace,
      `${STAGED_ARTIFACTS_DIR}/${artifactFileName(name)}`,
      content,
    );
    staged.push(name);
  }
  return staged;
}

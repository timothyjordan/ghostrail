import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONTAINER_IMAGE,
  dockerCpArgs,
  dockerExecArgs,
  dockerRmArgs,
  dockerRunArgs,
} from "./docker.js";
import { spawnCollect } from "./proc.js";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  Workspace,
} from "./types.js";

const KIND = "container";

async function docker(args: readonly string[], timeoutMs?: number): Promise<ExecResult> {
  return spawnCollect(["docker", ...args], timeoutMs === undefined ? {} : { timeoutMs });
}

/**
 * The recommended default for a shared tool: a fresh, disposable container per
 * item, on its own branch, with a clean filesystem and nothing bleeding between
 * runs. The repo is cloned on the host onto the new branch and copied into the
 * container, so the image only needs a shell (not git); commands run via
 * `docker exec`. Teardown force-removes the container.
 */
export class ContainerBackend implements Backend {
  readonly kind = KIND;

  /** True if the Docker CLI and daemon are reachable. */
  static async isAvailable(): Promise<boolean> {
    const result = await docker(["version", "--format", "{{.Server.Version}}"], 10_000);
    return result.exitCode === 0;
  }

  async provision(spec: ProvisionSpec): Promise<Workspace> {
    const id = randomUUID();
    const name = `ghostrail-${id}`;
    const image = spec.image ?? DEFAULT_CONTAINER_IMAGE;
    const hostClone = join(tmpdir(), "ghostrail-cc", id);
    await mkdir(join(tmpdir(), "ghostrail-cc"), { recursive: true });

    try {
      const clone = await spawnCollect(["git", "clone", "--quiet", spec.repoPath, hostClone]);
      if (clone.exitCode !== 0) throw new Error(`git clone failed: ${clone.stderr.trim()}`);
      // "create" makes a new branch off the base; "attach" checks out an existing branch.
      const checkoutArgs =
        spec.mode === "attach"
          ? ["checkout", spec.branch]
          : ["checkout", "-B", spec.branch, spec.baseBranch];
      const branch = await spawnCollect(["git", "-C", hostClone, ...checkoutArgs]);
      if (branch.exitCode !== 0) throw new Error(`git checkout failed: ${branch.stderr.trim()}`);

      const run = await docker(dockerRunArgs(name, image));
      if (run.exitCode !== 0) throw new Error(`docker run failed: ${run.stderr.trim()}`);

      const cp = await docker(dockerCpArgs(`${hostClone}/.`, name));
      if (cp.exitCode !== 0) {
        await docker(dockerRmArgs(name));
        throw new Error(`docker cp failed: ${cp.stderr.trim()}`);
      }

      return { id, backend: KIND, ref: name, branch: spec.branch };
    } finally {
      await rm(hostClone, { recursive: true, force: true });
    }
  }

  exec(
    workspace: Workspace,
    command: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    return docker(dockerExecArgs(workspace.ref, command, options), options.timeoutMs);
  }

  stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const args = dockerExecArgs(workspace.ref, command, options);
    return spawnCollect(["docker", ...args], {
      onLog,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
  }

  async teardown(workspace: Workspace): Promise<void> {
    await docker(dockerRmArgs(workspace.ref));
  }
}

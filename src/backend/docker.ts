import { homedir } from "node:os";
import { join } from "node:path";
import { isSafeMountContainerPath, isSafeMountHostPath } from "../config/load.js";
import type { BackendMount } from "../config/schema.js";
import type { ExecOptions } from "./types.js";

/** The image used when a container backend config gives none. */
export const DEFAULT_CONTAINER_IMAGE = "alpine:3";

/** Working directory inside every container. */
export const CONTAINER_WORKDIR = "/work";

/**
 * Where a staged Claude profile lands inside the container. Deliberately outside
 * {@link CONTAINER_WORKDIR} so it is never part of the repo the agent commits.
 */
export const CONTAINER_PROFILE_DIR = "/ghostrail-profile";

/**
 * The author a factory commit carries when the container has no git identity of
 * its own. A fresh container has no `user.name` or `user.email`, and git refuses
 * to commit without them, so the publish step would fail with "Author identity
 * unknown" on a run that is otherwise green.
 *
 * The factory really is the author here, so it says so rather than borrowing the
 * operator's name: a human's attribution comes from merging the PR. It is
 * written with `--system`, the lowest precedence, so a repo or image that
 * configures its own identity still wins.
 */
export const CONTAINER_GIT_IDENTITY = {
  name: "ghostrail",
  email: "ghostrail@users.noreply.github.com",
} as const;

/**
 * Validate and format a single container bind mount into Docker's `--mount`
 * argument (`type=bind,source=<host>,target=<container>[,readonly]`). Using
 * `--mount` rather than `-v` ensures Docker fails container creation if the
 * host path does not exist instead of silently creating an empty root-owned
 * directory on the host. Expands a leading `~/` on the host path.
 */
export function formatDockerMountArg(mount: BackendMount, homeDir: string = homedir()): string {
  if (!isSafeMountHostPath(mount.host)) {
    throw new Error(`unsafe container mount host path: ${JSON.stringify(mount.host)}`);
  }
  if (!isSafeMountContainerPath(mount.container)) {
    throw new Error(`unsafe container mount target path: ${JSON.stringify(mount.container)}`);
  }
  const resolvedHost = mount.host.startsWith("~/")
    ? join(homeDir, mount.host.slice(2))
    : mount.host;
  if (/[\0:,\r\n]/.test(resolvedHost)) {
    throw new Error(`unsafe resolved container mount host path: ${JSON.stringify(resolvedHost)}`);
  }
  const readonlySuffix = mount.readonly === false ? "" : ",readonly";
  return `type=bind,source=${resolvedHost},target=${mount.container}${readonlySuffix}`;
}

/**
 * Build `docker run` args for a long-lived, detached container that idles until
 * torn down. The container is named `name`, works out of {@link CONTAINER_WORKDIR},
 * applies any operator-configured bind mounts, and runs `sleep infinity` so
 * commands can be `docker exec`'d into it.
 */
export function dockerRunArgs(
  name: string,
  image: string,
  mounts: readonly BackendMount[] = [],
  homeDir?: string,
): string[] {
  const args = ["run", "-d", "--name", name, "-w", CONTAINER_WORKDIR];
  for (const mount of mounts) {
    args.push("--mount", formatDockerMountArg(mount, homeDir));
  }
  args.push(image, "sleep", "infinity");
  return args;
}

/** Options for {@link dockerExecArgs}. */
export interface DockerExecOptions extends ExecOptions {
  /**
   * Environment variable names whose values are inherited from the host
   * `docker` CLI's child process environment (`-e KEY`, never `-e KEY=VALUE`),
   * so secret values never appear in `docker` argv.
   */
  envByName?: readonly string[];
}

/**
 * Build `docker exec` args to run `command` inside container `name`.
 * A relative `options.cwd` is resolved under {@link CONTAINER_WORKDIR}; each
 * `options.env` entry becomes a `-e KEY=VALUE` flag (so non-secret container
 * overrides like `HOME` never mutate the host `docker` CLI's environment), and
 * each `options.envByName` key becomes a `-e KEY` flag (name only, so secret
 * values never appear in the host `docker` CLI argv and are inherited from the
 * `docker` child process environment instead), in insertion order.
 */
export function dockerExecArgs(
  name: string,
  command: readonly string[],
  options: DockerExecOptions = {},
): string[] {
  const args = ["exec"];
  if (options.stdin !== undefined) {
    args.push("-i");
  }
  const workdir =
    options.cwd !== undefined ? `${CONTAINER_WORKDIR}/${options.cwd}` : CONTAINER_WORKDIR;
  args.push("-w", workdir);
  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      args.push("-e", `${key}=${value}`);
    }
  }
  if (options.envByName) {
    for (const key of options.envByName) {
      args.push("-e", key);
    }
  }
  args.push(name, ...command);
  return args;
}

/** Build `docker cp` args to copy host `source` into `name`'s work dir. */
export function dockerCpArgs(source: string, name: string, dest = CONTAINER_WORKDIR): string[] {
  return ["cp", source, `${name}:${dest}`];
}

/** Build `docker rm -f` args to force-remove container `name`. */
export function dockerRmArgs(name: string): string[] {
  return ["rm", "-f", name];
}

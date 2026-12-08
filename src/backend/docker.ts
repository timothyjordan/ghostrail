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
 * Build `docker run` args for a long-lived, detached container that idles until
 * torn down. The container is named `name`, works out of {@link CONTAINER_WORKDIR},
 * and runs `sleep infinity` so commands can be `docker exec`'d into it.
 */
export function dockerRunArgs(name: string, image: string): string[] {
  return ["run", "-d", "--name", name, "-w", CONTAINER_WORKDIR, image, "sleep", "infinity"];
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

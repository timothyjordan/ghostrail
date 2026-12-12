import { fileURLToPath } from "node:url";

/**
 * The factory toolchain image tag. The setup guide and example configs
 * already name this, so it is effectively part of the public surface.
 */
export const DEFAULT_FACTORY_IMAGE = "ghostrail-factory:local";

/**
 * The `docker` directory that ships inside the installed package, holding
 * `factory.Dockerfile`. Resolved from this module's own URL, so it works from a
 * global install, an npx run, or a repo checkout alike.
 */
export function dockerDir(): string {
  return fileURLToPath(new URL("../../docker", import.meta.url));
}

/** Options for {@link dockerBuildArgs}. */
export interface DockerBuildOptions {
  /** Reuse Docker's layer cache instead of passing `--pull --no-cache`. */
  cached?: boolean;
}

/**
 * The argv for the image build, after the `docker` executable itself. Each
 * value is its own element, so a path containing a space survives: the command
 * is spawned directly, never through a shell.
 *
 * Passes `--pull` and `--no-cache` by default so rebuilding refreshes the base
 * image and installed toolchain. Pass `{ cached: true }` to omit them.
 */
export function dockerBuildArgs(
  dockerfile: string,
  context: string,
  tag: string,
  options?: DockerBuildOptions,
): string[] {
  if (options?.cached === true) {
    return ["build", "-f", dockerfile, "-t", tag, context];
  }
  return ["build", "--pull", "--no-cache", "-f", dockerfile, "-t", tag, context];
}

/**
 * The argv to inspect installed toolchain versions inside a built factory
 * image, after the `docker` executable itself. Prints `node`, `gh`, and
 * `claude` versions, falling back to `unknown` if any tool fails.
 */
export function dockerInspectVersionsArgs(tag: string): string[] {
  return [
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    tag,
    "-c",
    'n=$(node --version 2>/dev/null | head -n1); g=$(gh --version 2>/dev/null | head -n1); c=$(claude --version 2>/dev/null | head -n1); printf \'node %s\\ngh %s\\nclaude %s\\n\' "${n:-unknown}" "${g:-unknown}" "${c:-unknown}"',
  ];
}

/** Flags for `ghostrail image build` / `ghostrail image update`. */
export interface ImageFlags {
  tag: string;
  cached: boolean;
}

/**
 * Parse `--tag`/`-t <value>` and `--cached`. Tag defaults to
 * {@link DEFAULT_FACTORY_IMAGE}, and `cached` defaults to `false`. A tag flag
 * with no value, or an empty value, is ignored rather than producing an
 * unusable `docker build -t ""`. The last valid tag occurrence wins.
 */
export function parseImageFlags(argv: readonly string[]): ImageFlags {
  let tag = DEFAULT_FACTORY_IMAGE;
  let cached = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cached") {
      cached = true;
      continue;
    }
    const next = argv[i + 1];
    if ((arg === "--tag" || arg === "-t") && next !== undefined && next.length > 0) {
      tag = next;
      i++;
    }
  }
  return { tag, cached };
}

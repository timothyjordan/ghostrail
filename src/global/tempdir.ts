import { realpath } from "node:fs/promises";
import { sep } from "node:path";

/**
 * Whether a path sits under a scratch directory that is liable to vanish
 * (a reboot, a tmp sweep), which `init` uses to decline registering a
 * ghostrail there by default. Pure comparison logic, with the filesystem
 * touched only to resolve symlinks before comparing.
 */

const FALLBACK_ROOTS: readonly string[] = ["/tmp", "/var/tmp"];

export interface TempEnv {
  TMPDIR?: string;
}

/** The temp directory roots a path is checked against: `/tmp`, `/var/tmp`, and `$TMPDIR` if set. */
export function tempRoots(env: TempEnv): string[] {
  const roots = [...FALLBACK_ROOTS];
  if (env.TMPDIR !== undefined && env.TMPDIR.length > 0) roots.push(env.TMPDIR);
  return roots;
}

/**
 * Whether `path` is exactly one of `roots`, or nested under one, by path
 * component rather than by string prefix: `/tmp/foobar` is not a child of
 * `/tmp/foo`. Both sides are assumed already resolved. Pure, never throws.
 */
export function isUnderRoot(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}${sep}`));
}

/** `realpath`, falling back to the input unresolved when it cannot be read. */
async function resolveBestEffort(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/**
 * Whether `path` is at or under a temp directory: `$TMPDIR`, `/tmp`, or
 * `/var/tmp`. Both `path` and every root are resolved through symlinks first,
 * so `/tmp/x` and a `$TMPDIR` that points at it compare as one answer. Never
 * throws: a path or root that does not exist is compared as given.
 */
export async function isTempPath(path: string, env: TempEnv): Promise<boolean> {
  const [resolvedPath, resolvedRoots] = await Promise.all([
    resolveBestEffort(path),
    Promise.all(tempRoots(env).map(resolveBestEffort)),
  ]);
  return isUnderRoot(resolvedPath, resolvedRoots);
}

import { parse as parseToml } from "smol-toml";

/**
 * The registry of ghostrails: which repos this account has set up, so
 * `start` has something to offer and the board has something to list. Lives
 * beside `settings.toml` in the global dir.
 *
 * Everything here is pure. Reading and writing the file is the store's job, so
 * a malformed registry can be tested without a filesystem.
 */

/** One repo ghostrail knows about. */
export interface Ghostrail {
  /** Display name, from `[factory].name` or the directory. Never an identity. */
  name: string;
  /** Absolute path to the repo. This is the identity. */
  path: string;
  /** ISO date the entry was added, for the operator. Nothing reads it. */
  added: string;
  /**
   * Desired state: whether `start` should bring this one up. Not live state.
   * One flag, so the CLI, the board, and the service units cannot disagree.
   */
  watch: boolean;
}

/** The file name in the global dir. */
export const REGISTRY_FILE = "ghostrails.toml";

const HEADER = `# The ghostrails this account knows about: the repos ghostrail is set up for.
#
# Written by \`ghostrail init\` and topped up by \`ghostrail init --update\`.
# \`watch\` is desired state, what \`ghostrail start\` should bring up, not a
# statement about what is running right now.
#
# Safe to hand-edit. A file that does not parse is treated as no registry at
# all rather than half-trusted, so a typo here is loud, not silent.`;

/** True if `value` is a plain object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One entry, or undefined if any required field is missing or wrong-typed. */
function parseEntry(raw: unknown): Ghostrail | undefined {
  if (!isRecord(raw)) return undefined;
  const { name, path, added, watch } = raw;
  if (typeof name !== "string" || typeof path !== "string") return undefined;
  if (typeof added !== "string" || typeof watch !== "boolean") return undefined;
  return { name, path, added, watch };
}

/**
 * Parse the registry, or undefined when it cannot be trusted.
 *
 * All or nothing, exactly as `readManifest` treats a malformed manifest: a
 * half-trusted registry is worse than none, because silently dropping one bad
 * entry would quietly stop watching a ghostrail with no signal that anything
 * was wrong.
 *
 * A file with no `[[ghostrail]]` array is an empty registry, not a broken one:
 * nothing registered yet is a real state, and so is an explicitly empty
 * `ghostrail = []`. Unknown keys on an otherwise valid entry are ignored rather
 * than fatal, so a registry written by a later ghostrail still reads here.
 * Order is preserved exactly, and the array is fresh on every call.
 *
 * Two entries at the same path are malformed for the same reason: a parsed
 * registry never contains duplicate paths, which is what lets `upsert` and
 * `findByPath` stay as simple as they are.
 */
export function parseRegistry(toml: string): Ghostrail[] | undefined {
  let root: unknown;
  try {
    root = parseToml(toml);
  } catch {
    return undefined;
  }
  if (!isRecord(root)) return undefined;

  const raw = root.ghostrail;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;

  const entries: Ghostrail[] = [];
  const paths = new Set<string>();
  for (const item of raw) {
    const entry = parseEntry(item);
    if (entry === undefined) return undefined;
    // `path` is the identity, so two blocks claiming it is a contradiction
    // rather than a preference to resolve. Copying a block and forgetting to
    // change the path is a plausible hand-edit, and honouring either one of
    // them would silently ignore an edit the operator clearly meant.
    if (paths.has(entry.path)) return undefined;
    paths.add(entry.path);
    entries.push(entry);
  }
  return entries;
}

/** TOML-quote a string. The values here are paths and names, not arbitrary data. */
function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Render entries back to TOML, in the order given. Round-trips through
 * {@link parseRegistry}, which is what keeps a rewrite from mangling a file the
 * operator has edited.
 *
 * The layout is part of the contract: keys padded so the `=` signs line up, one
 * blank line between blocks. Both are for the human who opens this file, which
 * the header invites them to do.
 */
export function renderRegistry(entries: readonly Ghostrail[]): string {
  const blocks = entries.map((entry) =>
    [
      "[[ghostrail]]",
      `name  = ${quote(entry.name)}`,
      `path  = ${quote(entry.path)}`,
      `added = ${quote(entry.added)}`,
      `watch = ${entry.watch}`,
    ].join("\n"),
  );
  // A blank line between blocks. This file is advertised as hand-editable, and
  // run together the blocks are hard to read and give noisier diffs.
  return `${[HEADER, ...blocks].join("\n\n")}\n`;
}

/** The entry at `path`, or undefined. Exact string equality; callers resolve first. */
export function findByPath(entries: readonly Ghostrail[], path: string): Ghostrail | undefined {
  return entries.find((entry) => entry.path === path);
}

/**
 * Add `entry`, or replace the one at the same path.
 *
 * A replacement keeps its position so a diff of the file shows a changed block
 * rather than a move; a new entry appends. Neither argument is mutated.
 */
export function upsert(entries: readonly Ghostrail[], entry: Ghostrail): Ghostrail[] {
  const index = entries.findIndex((existing) => existing.path === entry.path);
  if (index === -1) return [...entries, entry];
  const next = [...entries];
  next[index] = entry;
  return next;
}

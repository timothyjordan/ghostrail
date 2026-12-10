import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { atomicWriteFile } from "../store/atomic-write.js";

/** The provenance manifest `init` writes at the repo root. Committed with the repo. */
export const MANIFEST_FILE = "ghostrail.template.json";

/**
 * Derive a default `[factory].name` from a repo directory path.
 *
 * Strips control characters and trims surrounding whitespace. Falls back to
 * `"ghostrail"` when the directory name is empty (such as `/` or blank input)
 * so every scaffolded config has a usable display name.
 */
export function defaultFactoryName(repoPath: string, fallback = "ghostrail"): string {
  if (repoPath.trim().length === 0) return fallback;
  const raw = basename(resolve(repoPath));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from directory names
  const cleaned = raw.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Substitute `[factory].name` in a template `ghostrail.toml` with `factoryName`,
 * preserving comments, blank lines, and all other sections verbatim.
 */
export function renderTemplateConfig(templateToml: string, factoryName: string): string {
  const safeName = factoryName.trim().length > 0 ? factoryName : "ghostrail";
  const lines = templateToml.split("\n");
  let inFactory = false;
  let replaced = false;
  const out = lines.map((line) => {
    const header = /^\s*\[([^\]]+)\]/.exec(line);
    if (header !== null) {
      inFactory = header[1]?.trim() === "factory";
      return line;
    }
    if (inFactory && !replaced) {
      const match = /^(\s*name\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*')(\s*(?:#.*)?)$/.exec(line);
      if (match !== null) {
        replaced = true;
        return `${match[1]}${JSON.stringify(safeName)}${match[3]}`;
      }
    }
    return line;
  });
  return out.join("\n");
}

/**
 * What `init` wrote, and from which template and version. `files` maps a
 * repo-relative path to the sha256 of the content as scaffolded, which is the
 * baseline a later `--diff` compares against to tell a local edit apart from an
 * upstream template change.
 */
export interface TemplateManifest {
  template: string;
  version: string;
  files: Record<string, string>;
  /**
   * Per-managed-region baselines, keyed by the same manifest key as `files`,
   * then by region id (TJ-1539). Absent on every repo scaffolded before regions
   * existed, which is why nothing may treat a missing entry as "unmodified".
   */
  regions?: Record<string, Record<string, string>>;
}

/**
 * How a scaffolded file stands relative to the shipped template. See
 * `specs/template-provenance.spec.md` for the decision table.
 */
export type FileStatus =
  | "missing"
  | "up-to-date"
  | "unknown-baseline"
  | "upstream-changed"
  | "locally-modified"
  | "conflict";

/** sha256 of `content` as lowercase hex. No normalization: bytes are bytes. */
export function hashContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Classify one file from three content hashes. Total and mutually exclusive:
 * every triple yields exactly one status. Never throws, never touches the disk.
 *
 * The baseline is what makes this more than a diff. Without it, "you edited
 * this" and "the template moved" are indistinguishable, and reporting the wrong
 * one would either hide an upstream fix or invite clobbering a customization.
 */
export function classify(
  current: string | undefined,
  template: string,
  baseline: string | undefined,
): FileStatus {
  if (current === undefined) return "missing";
  if (current === template) return "up-to-date";
  if (baseline === undefined) return "unknown-baseline";
  if (baseline === current) return "upstream-changed";
  if (baseline === template) return "locally-modified";
  return "conflict";
}

/**
 * The manifest to persist after an init run: existing baselines preserved, the
 * files this run wrote layered on top, retargeted to the current template and
 * version. Pure; neither argument is mutated.
 */
export function mergeManifest(
  existing: TemplateManifest | undefined,
  template: string,
  version: string,
  written: Record<string, string>,
  writtenRegions: Record<string, Record<string, string>> = {},
): TemplateManifest {
  const regions: Record<string, Record<string, string>> = {};
  // Copied a level deep, not spread. A shallow copy hands the caller's own
  // inner objects back inside the result, so a later edit to the returned
  // manifest reaches into the manifest that was passed in.
  for (const [key, hashes] of Object.entries(existing?.regions ?? {})) {
    regions[key] = { ...hashes };
  }
  for (const [key, hashes] of Object.entries(writtenRegions)) {
    // Per file, not per manifest: a run that merged one prompt must not drop
    // the region baselines recorded for every other file.
    regions[key] = { ...(regions[key] ?? {}), ...hashes };
  }
  // A file with no baselines left is not a file with an empty record of them.
  for (const [key, hashes] of Object.entries(regions)) {
    if (Object.keys(hashes).length === 0) delete regions[key];
  }
  return {
    template,
    version,
    files: { ...(existing?.files ?? {}), ...written },
    ...(Object.keys(regions).length === 0 ? {} : { regions }),
  };
}

/** True if `value` is a plain object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate a parsed manifest. Anything malformed is rejected outright rather
 * than partially trusted: a bad manifest must degrade to "baseline unknown",
 * never to a false claim that a file is unmodified.
 */
function parseManifest(raw: unknown): TemplateManifest | undefined {
  if (!isRecord(raw)) return undefined;
  const { template, version, files } = raw;
  if (typeof template !== "string" || typeof version !== "string") return undefined;
  if (!isRecord(files)) return undefined;
  const entries: Record<string, string> = {};
  for (const [key, value] of Object.entries(files)) {
    if (typeof value !== "string") return undefined;
    entries[key] = value;
  }
  const { regions } = raw;
  if (regions === undefined) return { template, version, files: entries };
  if (!isRecord(regions)) return undefined;
  const perFile: Record<string, Record<string, string>> = {};
  for (const [key, value] of Object.entries(regions)) {
    if (!isRecord(value)) return undefined;
    const hashes: Record<string, string> = {};
    for (const [id, hash] of Object.entries(value)) {
      if (typeof hash !== "string") return undefined;
      hashes[id] = hash;
    }
    perFile[key] = hashes;
  }
  return { template, version, files: entries, regions: perFile };
}

/** Read the manifest, or undefined if it is absent, unreadable, or malformed. */
export async function readManifest(repoPath: string): Promise<TemplateManifest | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(repoPath, MANIFEST_FILE), "utf8");
  } catch {
    return undefined;
  }
  try {
    return parseManifest(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** Write the manifest atomically as pretty JSON with a trailing newline. */
export async function writeManifest(repoPath: string, manifest: TemplateManifest): Promise<void> {
  const body = `${JSON.stringify(manifest, null, 2)}\n`;
  await atomicWriteFile(join(repoPath, MANIFEST_FILE), body);
}

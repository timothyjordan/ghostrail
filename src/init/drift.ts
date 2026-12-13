/**
 * What a customized scaffolded file is missing relative to the template it came
 * from. The manifest records a hash per file, not the text, so a three-way
 * merge is impossible for repos that already exist. What is possible, and what
 * every hand port has actually consisted of, is naming the two things a
 * template gains that a prompt must mention to work: a placeholder the renderer
 * substitutes, and a field the result parser reads.
 */

import { posix } from "node:path";

/** Placeholders and result-document fields a file is missing. */
export interface Signals {
  /** `{{name}}` placeholders the template renders and this file never mentions. */
  placeholders: string[];
  /** Result-document keys the template documents and this file does not. */
  fields: string[];
}

/**
 * `{{name}}`, with no inner spaces. The renderer substitutes exactly this
 * shape, so `{{ id }}` is deliberately not a match: reporting it would send
 * someone chasing a placeholder that never fires.
 */
const PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}/g;

/** A JSON key. Applied only to lines that also mention `"status"`. */
const JSON_KEY = /"([A-Za-z0-9_]+)"\s*:/g;

/** Sorted, deduplicated. A set with a stable order, so output never churns. */
function sortedSet(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * Every distinct `{{name}}` in the text, sorted and deduplicated. The array is
 * fresh on every call, so a caller may keep or mutate it freely.
 *
 * Case is preserved and significant: `{{ID}}` and `{{id}}` are two entries and
 * both are extracted. This is a syntactic scan, so a template writing `{{ID}}`
 * yields `ID` even though the renderer would not substitute it. That is a bug
 * in the template, and hiding it helps nobody.
 */
export function extractPlaceholders(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) names.push(match[1] as string);
  return sortedSet(names);
}

/**
 * Every distinct JSON key named on a line that also mentions `"status"`.
 *
 * Scoping to those lines is what keeps prose elsewhere in a prompt from
 * contributing a field. `status` itself is excluded: it is the discriminator,
 * present in every example, and never the thing a repo is missing.
 */
export function extractResultFields(text: string): string[] {
  const fields: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"status"')) continue;
    for (const match of line.matchAll(JSON_KEY)) {
      const key = match[1] as string;
      if (key !== "status") fields.push(key);
    }
  }
  return sortedSet(fields);
}

/**
 * What `template` has and `current` lacks. The difference runs one way only: a
 * repo carrying extra placeholders or fields is ahead or simply different, not
 * drifting behind, and `--update` has nothing to say about that.
 */
export function missingSignals(current: string, template: string): Signals {
  const has = (values: string[]) => new Set(values);
  const mine = { p: has(extractPlaceholders(current)), f: has(extractResultFields(current)) };
  return {
    placeholders: extractPlaceholders(template).filter((name) => !mine.p.has(name)),
    fields: extractResultFields(template).filter((name) => !mine.f.has(name)),
  };
}

/** True when there is nothing for a human to place. */
export function isClean(signals: Signals): boolean {
  return signals.placeholders.length === 0 && signals.fields.length === 0;
}

/** The prompt roles a config can name, in report order. */
export type PromptRole = "agent" | "respond" | "triage" | "learn" | "release";

/** Prompt paths a config names, by role. A role the config omits is absent. */
export type PromptPaths = Partial<Record<PromptRole, string>>;

const PROMPT_ROLES: readonly PromptRole[] = ["agent", "respond", "triage", "learn", "release"];

const ROLE_CONFIG_KEY: Record<PromptRole, string> = {
  agent: "[agent].prompt",
  respond: "[respond].prompt",
  triage: "[triage].prompt",
  learn: "[learn].prompt",
  release: "[release].prompt",
};

/**
 * Pair a template file with the repo file that plays the same part.
 *
 * The template's own config says which of its files fills each prompt role; the
 * repo's config says where that role lives in the repo. Pairing by role rather
 * than by path is the whole point: a repo that relocated its prompts (as
 * testbotpro did, to `ghostrail/prompts/`) was invisible to a path-based
 * comparison, which reported every real prompt as missing and named three files
 * that do not exist.
 *
 * Two absences need opposite answers, which is why `repoPrompts` is nullable:
 *
 * - `undefined` means the repo's config could not be read or parsed. Nothing is
 *   known about where anything lives, so fall back to the template's own path.
 *   Treating it as "no roles configured" would skip every prompt in the repo and
 *   report nothing at all, which is worse than guessing.
 * - A present object with the role missing means the config was read and simply
 *   does not enable that stage. There is nothing to compare, so skip it.
 *
 * Anything that is not a template prompt keeps its own relative path.
 */
export function repoPathFor(
  templateRel: string,
  templatePrompts: PromptPaths,
  repoPrompts: PromptPaths | undefined,
  optionalTemplatePrompts?: PromptPaths,
): string | undefined {
  for (const role of PROMPT_ROLES) {
    if (templatePrompts[role] !== templateRel) continue;
    return repoPrompts === undefined ? templateRel : repoPrompts[role];
  }
  if (optionalTemplatePrompts !== undefined) {
    for (const role of PROMPT_ROLES) {
      if (optionalTemplatePrompts[role] !== templateRel) continue;
      return repoPrompts?.[role] ?? templateRel;
    }
  }
  return templateRel;
}

/** A prompt file written by `init` that the repo's existing config does not reference. */
export interface UnreferencedPrompt {
  /** Repo-relative path that `init` just wrote. */
  writtenPath: string;
  /** Config key (for example `"[triage].prompt"`) that points elsewhere, when identifiable. */
  divergingKey?: string;
  /** Path that `divergingKey` points to in the repo's config. */
  configuredPath?: string;
}

function normalizePromptPath(path: string): string {
  if (path === "") return "";
  return posix.normalize(path.replaceAll("\\", "/")).replace(/^\.\//, "");
}

function pathBasename(path: string): string {
  const normalized = normalizePromptPath(path);
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

/**
 * Cross-check prompt files written by `init` against the prompt paths
 * referenced by the repo's existing `ghostrail.toml`.
 *
 * Any written file other than `ghostrail.toml` whose path does not appear in
 * `configPrompts` is reported as unreferenced. Opt-in template prompts listed
 * in `optionalTemplatePrompts` (whose role the template itself leaves disabled)
 * are suppressed unless the repo's config points that role at another path.
 * When the written path matches a role in `templatePrompts` (or uniquely
 * matches the filename of a configured prompt key when no role matched), the
 * diverging config key and its configured path are included.
 */
export function findUnreferencedWrittenPrompts(
  written: readonly string[],
  configPrompts: Readonly<Record<string, string>>,
  templatePrompts: PromptPaths,
  optionalTemplatePrompts?: PromptPaths,
): UnreferencedPrompt[] {
  const referenced = new Set(Object.values(configPrompts).map(normalizePromptPath));
  const configEntries = Object.entries(configPrompts);
  const result: UnreferencedPrompt[] = [];

  for (const writtenPath of written) {
    const normalized = normalizePromptPath(writtenPath);
    if (normalized === "ghostrail.toml") continue;
    if (referenced.has(normalized)) continue;

    let divergingKey: string | undefined;
    let configuredPath: string | undefined;
    let matchedRole = false;
    let matchedOptionalRole = false;

    for (const role of PROMPT_ROLES) {
      const templateRel = templatePrompts[role];
      if (templateRel === undefined || normalizePromptPath(templateRel) !== normalized) {
        continue;
      }
      matchedRole = true;
      const key = ROLE_CONFIG_KEY[role];
      const configured = configPrompts[key];
      if (configured !== undefined) {
        divergingKey = key;
        configuredPath = configured;
      }
      break;
    }

    if (!matchedRole && optionalTemplatePrompts !== undefined) {
      for (const role of PROMPT_ROLES) {
        const optionalRel = optionalTemplatePrompts[role];
        if (optionalRel === undefined || normalizePromptPath(optionalRel) !== normalized) {
          continue;
        }
        matchedRole = true;
        matchedOptionalRole = true;
        const key = ROLE_CONFIG_KEY[role];
        const configured = configPrompts[key];
        if (configured !== undefined) {
          divergingKey = key;
          configuredPath = configured;
        }
        break;
      }
    }

    if (matchedOptionalRole && divergingKey === undefined) continue;

    if (!matchedRole) {
      const base = pathBasename(normalized);
      const matches = configEntries.filter(([, value]) => pathBasename(value) === base);
      if (matches.length === 1) {
        const [key, value] = matches[0] as [string, string];
        divergingKey = key;
        configuredPath = value;
      }
    }

    result.push({
      writtenPath,
      ...(divergingKey === undefined ? {} : { divergingKey }),
      ...(configuredPath === undefined ? {} : { configuredPath }),
    });
  }

  return result;
}

/**
 * Format stdout notes for prompt files written by `init` that are not
 * referenced by the repo's existing `ghostrail.toml`.
 */
export function formatUnreferencedPromptNotes(unreferenced: readonly UnreferencedPrompt[]): string {
  const chunks: string[] = [];
  for (const item of unreferenced) {
    chunks.push(`\nnote: ${item.writtenPath} is not referenced by ghostrail.toml\n`);
    if (item.divergingKey !== undefined && item.configuredPath !== undefined) {
      chunks.push(`      ${item.divergingKey} points at ${item.configuredPath}\n`);
    }
    chunks.push("      the file just written will not be read by the factory\n");
  }
  return chunks.join("");
}

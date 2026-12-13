import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseEnvFile } from "./env-file.js";
import { type CredentialKey, DEFAULT_FORWARD_ENV } from "./known.js";

/** One credential the secrets file can carry. */
export interface SecretSpec {
  /** The variable name. */
  key: string;
  /** One line: what it is and where to get it. */
  description: string;
}

/** The secrets file holds credentials, so it is created owner-only. */
export const SECRETS_FILE_MODE = 0o600;
/** The global config dir, created owner-only for the same reason. */
export const SECRETS_DIR_MODE = 0o700;

/**
 * What each credential is for. Keyed by {@link CredentialKey}, so adding a name
 * to `DEFAULT_FORWARD_ENV` without describing it here is a type error rather
 * than a key silently missing from the scaffolded file.
 */
const DESCRIPTIONS: Record<CredentialKey, string> = {
  ANTHROPIC_API_KEY:
    "Claude Code (claude-code) metered API key. Wins over CLAUDE_CODE_OAUTH_TOKEN when both are set.",
  CLAUDE_CODE_OAUTH_TOKEN:
    "Claude Code (claude-code) Pro/Max subscription token from `claude setup-token`. Required for `claude-setup` profiles or containers; leave ANTHROPIC_API_KEY unset to use it.",
  OPENAI_API_KEY:
    "Codex (codex) OpenAI API key. Optional on local-worktree if signed in with `codex login`; required in containers.",
  GEMINI_API_KEY:
    'Antigravity (antigravity / agy) Gemini API key. Requires `"modelProvider": "gemini"` in ~/.gemini/antigravity-cli/settings.json; optional on local-worktree when signed in with `agy` or Antigravity App.',
  AGY_ADC_AUTH:
    "Antigravity (antigravity / agy) Google Cloud ADC toggle. Set to `true` after `gcloud auth application-default login`; optional when signed in with `agy`.",
  MUSE_API_KEY:
    "Muse (muse) API key. Optional on local-worktree if signed in with `muse`; required in containers.",
  GH_TOKEN:
    "GitHub token with repo + pull-request write. Optional on local-worktree if signed in with `gh auth login` and git; needed for containers, bot accounts, or headless hosts.",
  GITHUB_TOKEN: "Alternative name for the GitHub token, read when GH_TOKEN is unset.",
  LINEAR_API_KEY:
    "Linear personal API key (Settings > Security & Access). Required when [source].kind is linear.",
};

/** Every credential ghostrail reads, in forwarding order. */
export const KNOWN_SECRETS: readonly SecretSpec[] = DEFAULT_FORWARD_ENV.map((key) => ({
  key,
  description: DESCRIPTIONS[key],
}));

/**
 * A commented placeholder line: a comment whose first content is `KEY=`, with an
 * optional `export`. Requiring the `=` is what separates a placeholder from
 * prose that merely names a variable.
 */
const COMMENTED_ASSIGNMENT = /^#+\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * The variable names the content refers to, whether as a live assignment or as a
 * commented placeholder. Both count, so topping a file up never re-adds a
 * placeholder the file already carries.
 *
 * Only names are returned. No value is read, returned, or surfaced.
 */
export function mentionedKeys(content: string): Set<string> {
  const keys = new Set(Object.keys(parseEnvFile(content)));
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("#")) continue;
    const match = COMMENTED_ASSIGNMENT.exec(line);
    const key = match?.[1];
    if (key !== undefined) keys.add(key);
  }
  return keys;
}

/**
 * The known credentials the content does not mention, in `KNOWN_SECRETS` order.
 * `undefined` content (no file yet) means every one of them is missing. Names
 * the file carries that ghostrail does not read are ignored.
 */
export function missingSecrets(content: string | undefined): SecretSpec[] {
  if (content === undefined) return [...KNOWN_SECRETS];
  const mentioned = mentionedKeys(content);
  return KNOWN_SECRETS.filter((spec) => !mentioned.has(spec.key));
}

const HEADER = [
  "# ghostrail credentials.",
  "#",
  "# ghostrail reads this file on every run, watch, respond, and triage. A value",
  "# set here overrides the same variable in your environment (precedence: a",
  "# repo's .ghostrail.env, then this file, then the ambient environment).",
  "#",
  "# On the default local-worktree backend, agents with an existing host CLI login",
  "# (`agy`, `codex login`, `muse`, or `claude` without a `claude-setup` profile)",
  "# and GitHub via `gh auth login` + git do not need API keys here. Set",
  "# credentials below for metered API keys, a `claude-setup` profile, dedicated",
  "# bot accounts, containers, or a headless host without keyring/SSH access.",
  "#",
  "# Uncomment a line and fill in the value. Leave the rest commented: an",
  "# uncommented empty value would blank out a working credential from your",
  "# environment. This file is created mode 600 and belongs to you alone.",
];

/**
 * The description + commented placeholder block for one credential. A
 * description carrying newlines becomes one comment line per line, so no input
 * can produce an uncommented line and quietly turn the file into a live
 * assignment.
 */
function block(spec: SecretSpec): string[] {
  const description = spec.description.split("\n").map((line) => `# ${line}`);
  return ["", ...description, `# ${spec.key}=`];
}

/**
 * The full content of a fresh secrets file: a header, then a commented
 * placeholder per spec. Every line is a comment, so creating the file never
 * changes what ghostrail resolves.
 */
export function renderFile(specs: readonly SecretSpec[]): string {
  const lines = [...HEADER];
  for (const spec of specs) lines.push(...block(spec));
  return `${lines.join("\n")}\n`;
}

/**
 * Append placeholder blocks for `specs` to existing content, preserving every
 * byte of it up to its trailing newlines. Only the run of trailing newlines can
 * change, which keeps repeated runs from stacking blank lines.
 */
export function appendPlaceholders(existing: string, specs: readonly SecretSpec[]): string {
  if (specs.length === 0) return existing;
  const base = existing.replace(/\n+$/, "");
  const lines = ["# Added by ghostrail secrets-setup."];
  for (const spec of specs) lines.push(...block(spec));
  const body = `${lines.join("\n")}\n`;
  return base.trim().length === 0 ? body : `${base}\n\n${body}`;
}

/** The secrets file's content, or undefined when it does not exist. */
export async function readSecretsFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Write the secrets file owner-only, creating its directory owner-only too. */
export async function writeSecretsFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: SECRETS_DIR_MODE });
  await writeFile(path, content, { encoding: "utf8", mode: SECRETS_FILE_MODE });
}

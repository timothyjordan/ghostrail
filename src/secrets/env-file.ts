/**
 * Parse a dotenv-style file into key/value pairs.
 *
 * - One `KEY=VALUE` per line; a leading `export` and the whitespace after it are
 *   stripped. Any whitespace separates them, as in a shell, so `export\tKEY=v`
 *   yields the key `KEY` rather than one literally named `export\tKEY`.
 * - Blank lines and lines whose first non-space character is `#` are ignored.
 * - The key is everything before the first `=`, trimmed. A line with no `=`, or
 *   an empty key, is skipped.
 * - The value is everything after the first `=`, trimmed; if it is wholly wrapped
 *   in matching single or double quotes, the quotes are removed (and the inner
 *   text is not further trimmed). `=` characters in the value are preserved.
 *
 * Pure: no I/O, never throws for any string.
 */
/** A leading shell `export` and whatever whitespace separates it from the key. */
const EXPORT_PREFIX = /^export\s+/;

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    const withoutExport = line.replace(EXPORT_PREFIX, "");
    const eq = withoutExport.indexOf("=");
    if (eq === -1) continue;

    const key = withoutExport.slice(0, eq).trim();
    if (key.length === 0) continue;

    result[key] = unquote(withoutExport.slice(eq + 1).trim());
  }
  return result;
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/** Keys whose values are always treated as secrets, in addition to the suffix rule. */
const KNOWN_SECRET_KEYS = new Set([
  "LINEAR_API_KEY",
  "ANTHROPIC_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "NPM_TOKEN",
]);

const SECRET_KEY_PATTERN = /(_TOKEN|_KEY|_SECRET|_PASSWORD|APIKEY|PASSWORD)$/i;

/** True if a variable name denotes a secret (by known name or suffix). */
export function isSecretKey(key: string): boolean {
  return KNOWN_SECRET_KEYS.has(key) || SECRET_KEY_PATTERN.test(key);
}

/**
 * The distinct secret values in an environment map: the values of keys that
 * denote secrets (or are listed in `extraKeys`) and are at least 6 characters
 * (shorter values are ignored, to match the redactor). Order follows first
 * appearance.
 */
export function secretValuesOf(
  env: Record<string, string | undefined>,
  extraKeys?: readonly string[],
): string[] {
  const extra = extraKeys === undefined ? undefined : new Set(extraKeys);
  const seen = new Set<string>();
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (
      value !== undefined &&
      value.length >= 6 &&
      (isSecretKey(key) || extra?.has(key) === true) &&
      !seen.has(value)
    ) {
      seen.add(value);
      values.push(value);
    }
  }
  return values;
}

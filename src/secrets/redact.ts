/** Placeholder written in place of a redacted secret. */
export const REDACTION = "***";

/** Minimum secret length to redact, so short/empty values don't over-match. */
const MIN_SECRET_LENGTH = 6;

/**
 * Replace every occurrence of each known secret value in `text` with `***`.
 * Secrets shorter than {@link MIN_SECRET_LENGTH} are ignored so trivial values
 * don't blank out unrelated text. Redaction is applied before anything is
 * logged or shipped, and never after. Purely a string transform; the input
 * `secrets` is not mutated.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < MIN_SECRET_LENGTH) continue;
    result = result.split(secret).join(REDACTION);
  }
  return result;
}

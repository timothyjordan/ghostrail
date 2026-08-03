/**
 * Parse a short duration string into milliseconds.
 *
 * Accepts a whole, positive number followed by a single unit suffix:
 * `s` (seconds), `m` (minutes), or `h` (hours). Surrounding whitespace is
 * ignored; the input is case-sensitive on the unit. Examples: `"30m"`,
 * `"2h"`, `"90s"`.
 *
 * Returns the duration in milliseconds, or `null` if the string is not a valid
 * duration (empty, no unit, non-integer, zero/negative, unknown unit, or extra
 * characters).
 */
export function parseDuration(input: string): number | null {
  const trimmed = input.trim();
  const match = /^(\d+)(s|m|h)$/.exec(trimmed);
  if (match === null) return null;

  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;

  const unit = match[2];
  const unitMs = unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  return amount * unitMs;
}

# parseDuration

Parse a short duration string into milliseconds.

## Should

- Accept a whole positive integer followed by exactly one unit suffix: `s`
  (seconds), `m` (minutes), or `h` (hours).
- `parseDuration("90s")` is `90_000`. `parseDuration("30m")` is `1_800_000`.
  `parseDuration("2h")` is `7_200_000`. `parseDuration("1s")` is `1000`.
- Ignore surrounding whitespace: `parseDuration("  30m ")` equals
  `parseDuration("30m")`.
- Return `null` for anything not matching that grammar, including: the empty
  string, whitespace only, a bare number with no unit (`"30"`), a bare unit
  (`"m"`), zero (`"0s"`), a negative sign (`"-5m"`), a decimal (`"1.5h"`),
  an unknown or uppercase unit (`"5d"`, `"5M"`, `"5H"`), multiple units
  (`"1h30m"`), or extra characters (`"30m "` is fine but `"30 m"` and `"30ms"`
  are not).

## Acceptance criteria

- Never throws for any string input.
- Returns either a positive integer number of milliseconds or `null`.
- Unit matching is case-sensitive (`s`/`m`/`h` only).

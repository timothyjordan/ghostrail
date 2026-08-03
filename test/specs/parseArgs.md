# parseArgs

Parse ghostrail CLI arguments (an argv array with the node binary and script
path already stripped) into a single `ParsedCommand`.

`ParsedCommand` is one of:
- `{ command: "version" }`
- `{ command: "help" }`
- `{ command: "unknown"; raw: string }`

## Should

- **Empty input shows help.** `parseArgs([])` returns `{ command: "help" }`.
- **Version tokens report the version.** Any of `--version`, `-v`, or `version`
  appearing as a token yields `{ command: "version" }`.
- **Help tokens show help.** Any of `--help`, `-h`, or `help` appearing as a
  token yields `{ command: "help" }`.
- **Left-most recognized token wins.** When more than one recognized token is
  present, the command is decided by the token that appears earliest in the
  array. For example `["--help", "--version"]` yields `help`, and
  `["--version", "--help"]` yields `version`.
- **Unrecognized input is unknown.** If no token is a recognized version or help
  token, the result is `{ command: "unknown", raw }` where `raw` is the first
  token of the input.
- **Unknown skips over unrecognized leading tokens to a recognized one.** A
  recognized token anywhere in the array still wins over earlier unrecognized
  tokens; unknown is returned only when no token is recognized. For example
  `["deploy", "--help"]` yields `help`, while `["deploy", "now"]` yields
  `{ command: "unknown", raw: "deploy" }`.

## Acceptance criteria

- Returns a `ParsedCommand` for every array of strings.
- Never throws for ordinary string inputs.
- Does not mutate its argument.
- Token matching is exact and case-sensitive: `Help`, `VERSION`, `--Version`, or
  `help ` (with surrounding whitespace) are not recognized tokens and, if they
  are the only tokens, produce `unknown` with `raw` equal to the first token.

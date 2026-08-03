/**
 * A parsed top-level ghostrail command.
 *
 * The Phase 0 scaffold recognizes only `help` and `version`; the loop
 * subcommands (`run`, `respond`, `board`, ...) arrive in later sub-issues.
 */
export type ParsedCommand =
  | { command: "version" }
  | { command: "help" }
  | { command: "unknown"; raw: string };

const VERSION_TOKENS = new Set(["--version", "-v", "version"]);
const HELP_TOKENS = new Set(["--help", "-h", "help"]);

/**
 * Parse ghostrail CLI arguments (argv with the node binary and script path
 * already stripped) into a single command.
 *
 * Intent:
 * - No arguments shows help.
 * - The left-most recognized token wins: `--version`/`-v`/`version` report the
 *   version, `--help`/`-h`/`help` show help.
 * - If no token is recognized, the command is `unknown` and the first token is
 *   echoed back so the caller can name it in an error.
 */
export function parseArgs(argv: readonly string[]): ParsedCommand {
  if (argv.length === 0) return { command: "help" };

  for (const arg of argv) {
    if (VERSION_TOKENS.has(arg)) return { command: "version" };
    if (HELP_TOKENS.has(arg)) return { command: "help" };
  }

  return { command: "unknown", raw: argv[0] ?? "" };
}

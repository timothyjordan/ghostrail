import process from "node:process";
import { parseArgs } from "./args.js";
import { renderHelp } from "./commands/help.js";
import { VERSION } from "./version.js";

/** Minimal stream sink so `run` can be driven and observed in tests. */
export interface Streams {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultStreams: Streams = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/**
 * Execute the ghostrail CLI for the given arguments (argv with the node binary
 * and script path already stripped) and return the intended process exit code.
 *
 * `run` performs no process-level side effects beyond writing to the provided
 * streams, so it is safe to call directly from tests.
 */
export function run(argv: readonly string[], streams: Streams = defaultStreams): number {
  const parsed = parseArgs(argv);
  switch (parsed.command) {
    case "version":
      streams.out(`${VERSION}\n`);
      return 0;
    case "help":
      streams.out(`${renderHelp()}\n`);
      return 0;
    case "unknown":
      streams.err(`ghostrail: unknown command '${parsed.raw}'\n\n`);
      streams.out(`${renderHelp()}\n`);
      return 1;
  }
}

import process from "node:process";
import { parseArgs } from "./args.js";
import {
  cmdArtifacts,
  cmdBoard,
  cmdClaudeSetup,
  cmdDashboard,
  cmdDoctor,
  cmdImage,
  cmdInit,
  cmdInstall,
  cmdLs,
  cmdRelease,
  cmdRespond,
  cmdRun,
  cmdSecretsSetup,
  cmdSelfUpdate,
  cmdSkill,
  cmdStart,
  cmdStatus,
  cmdStop,
  cmdTriage,
  cmdWatch,
} from "./cli/commands.js";
import { renderCommandHelp, renderHelp } from "./commands/help.js";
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
 * and script path already stripped) and resolve the intended process exit code.
 * Subcommands (`run`, `respond`) dispatch to their handlers; otherwise the
 * top-level flags (`help`, `version`) are handled here.
 *
 * `run` performs no process-level side effects beyond writing to the provided
 * streams and whatever the dispatched command does.
 */
export async function run(
  argv: readonly string[],
  streams: Streams = defaultStreams,
): Promise<number> {
  const [first, ...rest] = argv;

  // `ghostrail help <command>` and `ghostrail <command> --help` are the same
  // topic page. The second form is checked before dispatch so that typing
  // `ghostrail watch --help` shows help instead of starting a tick.
  if (first === "help" && rest.length > 0) {
    const topic = renderCommandHelp(rest[0] ?? "");
    if (topic === undefined) {
      streams.err(`ghostrail: no help for '${rest[0] ?? ""}'\n\n`);
      streams.out(`${renderHelp()}\n`);
      return 1;
    }
    streams.out(`${topic}\n`);
    return 0;
  }
  if (first !== undefined && (rest.includes("--help") || rest.includes("-h"))) {
    const topic = renderCommandHelp(first);
    if (topic !== undefined) {
      streams.out(`${topic}\n`);
      return 0;
    }
  }

  if (first === "run") return cmdRun(rest, streams);
  if (first === "watch") return cmdWatch(rest, streams);
  if (first === "triage") return cmdTriage(rest, streams);
  if (first === "respond") return cmdRespond(rest, streams);
  if (first === "release") return cmdRelease(rest, streams);
  if (first === "board") return cmdBoard(rest, streams);
  if (first === "init") return cmdInit(rest, streams);
  if (first === "skill") return cmdSkill(rest, streams);
  if (first === "install") return cmdInstall(rest, streams);
  if (first === "image") return cmdImage(rest, streams);
  if (first === "self-update") return cmdSelfUpdate(rest, streams);
  if (first === "artifacts") return cmdArtifacts(rest, streams);
  if (first === "ls") return cmdLs(rest, streams);
  if (first === "dashboard") return cmdDashboard(rest, streams);
  if (first === "start") return cmdStart(rest, streams);
  if (first === "stop") return cmdStop(rest, streams);
  if (first === "status") return cmdStatus(rest, streams);
  if (first === "claude-setup") return cmdClaudeSetup(rest, streams);
  if (first === "secrets-setup") return cmdSecretsSetup(rest, streams);
  if (first === "doctor") return cmdDoctor(rest, streams);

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
